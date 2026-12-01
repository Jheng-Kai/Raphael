//! The commands the main window calls, and the device settings behind some of them.
//!
//! - `core_call` passes a call on to the core, but only the methods the main window needs; the
//!   dictation methods and the ones that ask Raphael something (`agent.ask`, `agent.confirm`,
//!   `agent.cancel`) are the controller's alone. The main window may read and clear the record of
//!   the conversations (`agent.history.`), and stop one background task it names
//!   (`worker.cancel {task_id}`) or run one that did not finish again (`worker.rerun {task_id}`), the
//!   way the tray stops the one that runs. It may read, edit and clear a memory document and
//!   clear the summary of the conversation (`memory.get`, `memory.update`, `memory.clear`,
//!   `memory.summary_clear`), with its params checked here first; and manage the members of the owner's team, their groups
//!   and their routines (`members.*`, `groups.*`, `routines.*`, each by its name).
//! - `agent_ask_text`, `agent_question_open` and `agent_question_answer` are the 拉斐爾 page's own
//!   way to Raphael, through the dictation controller rather than the core
//!   ([`crate::dictation::Desk`]): a question typed in its composer (some text, of a bounded
//!   length), and the YES/NO question that is open, which the page shows on a card and may answer
//!   by its id, as the overlay's buttons do, while the window has the focus. `agent_page_shown`
//!   says whether the page is on screen: while it is, and the window is in front, a question to
//!   Raphael is shown there alone, not on the overlay too.
//! - `device_settings_get` and `device_settings_set` read and change `device.json`
//!   ([`crate::device_settings`]). A change takes effect at once: the hotkeys, the microphone,
//!   autostart, the overlay, the window's theme and the dictation mode are updated, and only then
//!   is the file written. (A dictation that is under way finishes in the mode it began in.)
//!   `device_computer_app_remove` takes one app off the always-allowed list of 電腦操作, from the
//!   list as it is under the settings' lock.
//! - `keyboard_has_altgr`, `accessibility_access` and `hotkeys_pause` are small helpers of the settings page.
//! - `owner_clipboard_text` reads the owner's clipboard text, once, for the desktop viewer's paste into a member's
//!   computer; the page asks only while the owner holds that screen's control.
//! - `hotkeys_practice` lets the first-run guide's lessons hear the keys without a dictation
//!   starting; `mic_access` says whether the privacy settings let desktop apps use the microphone.
//! - `microphone_permission` reads macOS's answer for the microphone without asking, and
//!   `microphone_ask` asks it when the owner presses 測試麥克風 on the settings page.
//! - `main_events` is the channel on which the main window hears the core and the app (the
//!   microphone's loudness, a model's download, a turn of the conversations written or completed, a
//!   background task that moved on, learning that is limited, the tray's pages, the hotkeys that
//!   were pressed and where a dictation is).
//! - `window_hotkey` hands the hotkeys that the main window sees while it has the focus, and the
//!   keyboard hook may not, to the hotkey service, which treats them as the hook's.
//!
//! Except for `floating_controls`, commands here belong to the main window and refuse a call from any other webview
//! (`require_main`); the overlay page only loads its own files, but it is a webview too.
//!
//! [`start`] is called once from `setup` in `lib.rs`. Like the other parts of the app it takes
//! what it needs from the app state with `try_state`: after a failure to start, the core, the
//! hotkeys or the overlay may not be there, and the settings page still has to work.
//!
//! The window may also read and set the services of Raphael's tools (`services.status`,
//! `services.set_key`, `services.clear_key`), and a typed question may carry images and PDFs
//! (`agent_ask_text`'s `attachments`, which go on to `agent.ask` untouched).
//!
//! Never log the params of a call: `secrets.set_openrouter_key` carries the OpenRouter key,
//! `services.set_key` a service's key, and a typed question's attachments the owner's files.

use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_autostart::ManagerExt;
use tokio::sync::broadcast::error::RecvError;

use crate::core_process::{CORE_DOWN, CORE_READY, CORE_RESTARTED, CoreApi, CoreProcess};
use crate::device_settings::{
    self, Appearance, DeviceSettings, DeviceStore, DictationMode, FILE_NAME, Subtitles,
};
use crate::dictation::{DeskHandle, ModeCell, QuestionNews, TypedQuestion, VoiceExtra};
use crate::hotkey::{Bindings, HotkeyEvent, HotkeyService, WindowHotkey};
use crate::mic_access::{self, MicAccess};
use crate::notices::LanguageCell;
use crate::overlay::{AskPrompt, ConfirmSender, Confirmation, Overlay};
use crate::rpc::{CORE_EXITED, Notification, RpcError, TIMEOUT};
use crate::template_file;

/// What `core_call` says when there is no core to call.
const CORE_NOT_RUNNING: &str = "Raphael's core is not running";

/// Whether the core is sending the microphone's loudness to the settings page: set by a
/// successful `audio.monitor` from the page. When the core restarts it is switched on again in
/// the new core ([`restore_core`]), so the page need not know about restarts.
static MONITORING: AtomicBool = AtomicBool::new(false);
/// Whether the first-run guide is practising: the keys are reported to the page (`MainEvent::Hotkey`)
/// but start no dictation and no question. Set by `hotkeys_practice`; a page that subscribes again
/// (it was reloaded) ends it, so that a lesson that was lost cannot leave the keys dead.
static PRACTICE: AtomicBool = AtomicBool::new(false);
/// Whether the main window shows the 拉斐爾 page, with neither the settings over it nor the
/// first-run guide in its place. Set by `agent_page_shown` each time that changes; a page that
/// subscribes again (it was reloaded) starts without it, until it says so. While it is set and the
/// window is in front, a question to Raphael is shown on that page alone, not on the overlay too
/// ([`crate::dictation::AppFront`]).
static AGENT_PAGE: AtomicBool = AtomicBool::new(false);
/// The task that passes the core's notifications on to the page that last called `main_events`.
static FORWARDER: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

/// A page of the main window that the tray's menu can open (`TrayPage` in types.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TrayPage {
    Agent,
    History,
    Dictionary,
    Settings,
}

/// The one thing the tray's menu asks the page to do once it is open.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TrayAction {
    /// The dictionary's fields for a new word open, with the cursor in the word.
    AddWord,
}

/// A key of Raphael that was pressed, as the first-run guide hears of it (`MainEvent::Hotkey`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HotkeyKind {
    DictationDown,
    DictationUp,
    AgentDown,
    AgentUp,
    PasteLast,
    Tidy,
    Cancel,
    CancelKey,
    CancelReset,
}

impl From<HotkeyEvent> for HotkeyKind {
    fn from(event: HotkeyEvent) -> Self {
        match event {
            HotkeyEvent::DictationDown => Self::DictationDown,
            HotkeyEvent::DictationUp => Self::DictationUp,
            HotkeyEvent::AgentDown | HotkeyEvent::ConversationDown { .. } => Self::AgentDown,
            HotkeyEvent::AgentUp => Self::AgentUp,
            HotkeyEvent::PasteLast => Self::PasteLast,
            HotkeyEvent::Tidy => Self::Tidy,
            HotkeyEvent::Cancel => Self::Cancel,
            HotkeyEvent::CancelKey => Self::CancelKey,
            HotkeyEvent::CancelReset => Self::CancelReset,
        }
    }
}

/// Where a dictation or a question is, as the first-run guide hears of it (`MainEvent::Dictation`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DictationPhase {
    /// The microphone is open.
    Listening,
    /// The key was released and the text is being made.
    Processing,
    /// The text reached the window that had the focus.
    Pasted,
    /// The person cancelled it.
    Cancelled,
    /// It ended without text in the window: an error, silence, or a copy only.
    Failed,
}

/// What the main window is told about the core, and about the app's own side of learning and
/// of the tray.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type")]
pub enum MainEvent {
    /// The subscribed core has answered hello; safe to retry startup reads.
    CoreReady,
    /// Fixed prerequisite metadata only, never the service's error text or credentials.
    SetupMissing {
        missing: Value,
    },
    /// Ephemeral member activity, independent of the conversation currently open.
    MemberActivity {
        member_id: u64,
        state: String,
        label: String,
    },
    /// A successful dictation delivered to our own process, for in-memory composer learning.
    /// Never logged or replayed to a later subscriber.
    DictationPasted {
        text: String,
    },
    /// Loudness of the microphone, 0 to 1, while the microphone is being monitored.
    Level {
        value: f32,
    },
    /// A speech model is being downloaded.
    ModelProgress {
        name: String,
        done: u64,
        total: u64,
    },
    /// What an import of Team skills is doing (`fetch`, `read` with `done` of `total` skills, `install`), by the id the window
    /// gave the import.
    SkillImportProgress {
        import_id: String,
        step: String,
        done: Option<u64>,
        total: Option<u64>,
    },
    /// Learning from corrections cannot read what the user types in `app`, so it learns less
    /// there. Sent at most once per `app` and `reason` while the app runs, whenever the main
    /// window is listening (a window that subscribes later is told then). The identifiers are
    /// stable: `app` is `vscode`, `cursor`, `vscodium`, `windsurf`, `trae` or `positron`;
    /// `reason` is `accessibility_off` (the editor's `editor.accessibilitySupport` is off, so
    /// its text box is empty to other programs, and only ASCII typed on the US layout can be
    /// followed; setting it to `"on"` fixes that).
    LearnLimited {
        app: String,
        reason: String,
    },
    /// A tray menu item asks for a page, and perhaps one thing to do there. It is sent before the
    /// window is shown, so that the window opens on that page. The first-run guide ignores it.
    TrayOpen {
        page: TrayPage,
        #[serde(skip_serializing_if = "Option::is_none")]
        action: Option<TrayAction>,
    },
    /// A turn of the conversations was written or completed (`agent.turn`): the page of the
    /// conversations reads it again. Only its id and the thread it is in (`member_id`: 0 is
    /// Raphael's, and a core from before the members names none): what was said stays in the core.
    AgentTurn {
        turn_id: u64,
        member_id: u64,
    },
    ConversationsChanged {
        member_id: u64,
    },
    QuotaChanged,
    /// A subscription window is nine-tenths used (`quota.warning`, told once per window by the core): the window says
    /// which one, what is left and when it resets (`resets_at`, unix seconds). Only these known identifiers and numbers
    /// pass, never a provider's words.
    QuotaWarning {
        provider: String,
        period: String,
        remaining_percent: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        resets_at: Option<u64>,
    },
    ActionModeChanged,
    /// Data changed: the window re-reads it without receiving private content.
    RoutinesChanged {
        member_id: u64,
    },
    CalendarChanged,
    RoomsChanged {
        room_id: u64,
    },
    MembersChanged,
    ProvidersChanged,
    /// The owner refused Raphael the macOS Keychain (`keychain.refused`, told at once and at most once a minute after):
    /// the window says so and offers to be asked again (R-PRIV-KEYCHAIN-01). Nothing else passes.
    KeychainRefused,
    SettingsChanged,
    ConnectionsChanged,
    BrainsChanged,
    MemoryChanged {
        member_id: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        space: Option<String>,
    },
    /// A background task moved on (`worker.changed`): a step was taken, or it started or ended.
    /// `running` is whether any task is under way.
    WorkerChanged {
        task_id: u64,
        state: String,
        running: bool,
    },
    /// A service is signed in to with a code typed at its own page (`integrations.device_code`):
    /// the window shows `user_code` and opens `verification_uri`. The code is not logged.
    DeviceCode {
        catalog_id: String,
        name: String,
        user_code: String,
        verification_uri: String,
        expires_in: u64,
    },
    /// That sign-in ended, however it ended (`integrations.device_done`): the code goes.
    DeviceDone {
        catalog_id: String,
    },
    ModelsFilled {
        source: String,
        roles: Vec<String>,
    },
    ModelMissing {
        role: String,
    },
    /// A connected app's account stopped working at Composio (`connectors.lost`): the window says so once, with a way
    /// to sign in again. `id` is the app's (`composio:<slug>`), `name` the name it is shown by.
    ConnectionLost {
        id: String,
        name: String,
    },
    /// A key of Raphael went down or up, from the global hook or from the window itself. Sent for
    /// every key event, whether or not the guide is practising; the keys are never named.
    Hotkey {
        kind: HotkeyKind,
    },
    /// A dictation (`agent: false`) or a question to Raphael (`agent: true`) moved on. Only the
    /// phase: what was said stays in the core.
    Dictation {
        phase: DictationPhase,
        agent: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        member_id: Option<u64>,
    },
    /// Raphael asks a YES/NO question, which the overlay shows: the 拉斐爾 page shows it on its card
    /// too and may answer it (`agent_question_answer`). Its words are shown, never logged.
    AgentQuestion(AskPrompt),
    /// The question `id` was answered (on the overlay or the page), ran out, or was dropped with
    /// its session: the card goes.
    AgentQuestionClosed {
        id: String,
    },
    /// The microphone's loudness, 0 to 1, while a question to Raphael is recorded: the ring around
    /// the person's picture in the 拉斐爾 page's voice mode follows it. Never a dictation's.
    VoiceLevel {
        value: f32,
    },
    /// A member template file was opened from the file manager (`template_file`): the window asks for its text with
    /// `member_template_pending` and shows the import review. The file is not in the event.
    TemplateFile,
}

impl From<QuestionNews> for MainEvent {
    fn from(news: QuestionNews) -> Self {
        match news {
            QuestionNews::Open(prompt) => Self::AgentQuestion(*prompt),
            QuestionNews::Closed(id) => Self::AgentQuestionClosed { id },
        }
    }
}

/// The most events kept for a main window that has not subscribed yet.
const WAITING_MAX: usize = 8;

/// The page that last called `main_events`, and the events the app itself had for the main
/// window before there was one (they do not come from the core, so no notification waits for it).
struct Page {
    channel: Option<Channel<MainEvent>>,
    waiting: Vec<MainEvent>,
}

impl Page {
    const fn new() -> Self {
        Self {
            channel: None,
            waiting: Vec::new(),
        }
    }

    /// Sends the event, or keeps it for the next page when there is none or it is gone.
    fn deliver(&mut self, event: MainEvent) {
        if let Some(channel) = &self.channel {
            if channel.send(event.clone()).is_ok() {
                return;
            }
            self.channel = None;
        }
        // Dictation text is only for the currently focused composer, never a later page.
        if matches!(event, MainEvent::DictationPasted { .. }) {
            return;
        }
        if self.waiting.len() < WAITING_MAX {
            self.waiting.push(event);
        }
    }

    /// A page subscribed: it gets what was waiting, and what comes from now on.
    fn subscribe(&mut self, channel: Channel<MainEvent>) {
        for event in std::mem::take(&mut self.waiting) {
            if channel.send(event.clone()).is_err() {
                self.waiting.push(event);
            }
        }
        self.channel = Some(channel);
    }
}

static PAGE: Mutex<Page> = Mutex::new(Page::new());

/// Tells the main window something that did not come from the core (see [`MainEvent`]).
pub fn tell_main_window(event: MainEvent) {
    PAGE.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .deliver(event);
}

/// Whether the guide is practising the keys (see [`PRACTICE`]).
pub fn practising() -> bool {
    PRACTICE.load(Ordering::SeqCst)
}

/// What the dictation task does with a key event: tells the main window about it, and says whether
/// the controller is to act on it. While the guide practises, the keys that would start or end a
/// dictation, a question or a paste are only reported; Esc always goes on, so that nothing can get
/// stuck.
pub fn report_hotkey(event: HotkeyEvent) -> bool {
    tell_main_window(MainEvent::Hotkey { kind: event.into() });
    acts_on(event, practising())
}

/// Whether the controller acts on `event` while the guide `practising` or not.
fn acts_on(event: HotkeyEvent, practising: bool) -> bool {
    !practising || matches!(event, HotkeyEvent::Cancel)
}

// ---------- who may call ----------

/// `Ok` when a webview labelled `label` may call the commands of the window `window`.
pub(crate) fn ensure_caller(label: &str, window: &str) -> Result<(), String> {
    if label == window {
        Ok(())
    } else {
        Err(format!(
            "the \"{label}\" webview may not call the commands of the \"{window}\" window"
        ))
    }
}

pub(crate) fn require_main(webview: &Webview) -> Result<(), String> {
    ensure_caller(webview.label(), crate::MAIN_WINDOW)
}

// Only these passive pages may report geometry, and only for their own window.
const FLOATING_CONTROL_WINDOWS: &[&str] = &[crate::OVERLAY_WINDOW, "learned"];
fn floating_controls_allowed(label: &str) -> bool {
    FLOATING_CONTROL_WINDOWS.contains(&label)
}

#[tauri::command]
pub fn floating_controls(
    app: AppHandle,
    webview: Webview,
    revision: u64,
    rects: Vec<crate::overlay::mouse::ControlRect>,
    held: bool,
) -> Result<(), String> {
    if !floating_controls_allowed(webview.label()) {
        return Err("this window cannot report floating controls".into());
    }
    let mouse = app
        .state::<crate::overlay::mouse::Windows>()
        .get(webview.label())
        .ok_or("floating window is missing")?;
    mouse.report(revision, rects, held)
}

// ---------- calls to the core ----------

const ALLOWED_PREFIXES: [&str; 8] = [
    "history.",
    "dictionary.",
    "settings.",
    "secrets.",
    "status.",
    "agent.history.",
    "integrations.",
    "toolsets.",
];
// `models.` is no prefix here: it names the speech models of this computer (`models.status`,
// `models.ensure`, and the catalogue the speech-to-text picker offers: `models.local`,
// `models.local_use`, `models.local_cancel`, `models.local_delete`) as well as OpenRouter's catalog
// (`models.catalog`), and each is let through by name, so that a method added there later is not
// opened to the page by accident.
// The messaging connections are named one by one, for the same reason. A message that arrives from
// a messaging app has no way to reach any of them: only this window does.
// A slice, not a fixed-length array: branches that each add a method merge without a count to fix.
const ALLOWED_METHODS: &[&str] = &[
    "integrations.proposal",
    // The owner chose to be asked again after refusing the macOS Keychain (R-PRIV-KEYCHAIN-01).
    "keychain.ask_again",
    "computer.viewer_status",
    "computer.message_paths",
    "computer.teach",
    "computer.viewer_open",
    "computer.viewer_renew",
    "computer.viewer_control",
    "computer.viewer_close",
    // The owner's paste into and copy out of the computer they hold, and a file they hand it (R-PASTE-02, R-COMP-FILE-01).
    "computer.viewer_clipboard",
    "computer.viewer_put_file",
    "computer.lifecycle",
    "computer.wallpaper",
    "folders.info",
    "folders.switch_branch",
    "folders.member",
    "pages.open",
    // Where a YouTube video plays inside the window on a Mac (the core's page host, `/v/<id>`).
    "pages.video_base",
    "pages.viewing",
    // What the owner left on a page (its fields, its storage), kept with the page (R-PAGE-14).
    "pages.state",
    "owner_questions.answer",
    "owner_questions.bring",
    "pages.tool_call",
    "home.overview",
    "connectors.catalog",
    "connectors.categories",
    "connectors.toolkit",
    "connectors.connect",
    "connectors.status",
    "connectors.disconnect",
    "connectors.tools",
    "connectors.set_tools",
    "connectors.set_key",
    "connectors.reveal_key",
    "connectors.google.configure",
    "connectors.google.connect",
    "audio.devices",
    "audio.monitor",
    "languages.list",
    "models.status",
    "models.ensure",
    "models.local",
    "models.local_use",
    "models.local_cancel",
    "models.local_delete",
    "models.catalog",
    "providers.kinds",
    "providers.list",
    "brains.cli",
    "brains.cli_login",
    "brains.cli_disconnect",
    "providers.add",
    "providers.update",
    "providers.remove",
    "providers.test",
    "providers.models",
    "chatgpt.status",
    "chatgpt.sign_in",
    "chatgpt.cancel",
    "chatgpt.sign_out",
    "chatgpt.models",
    "stats.summary",
    "usage.allowances",
    // Settings › 用量 › 分析: a read-only period of spending, replies, tools and messages. The export stays closed.
    "usage.analytics",
    "messaging.telegram.status",
    "messaging.telegram.connect",
    "messaging.telegram.set_enabled",
    "messaging.telegram.approve",
    "messaging.telegram.reject",
    "messaging.telegram.remove_user",
    "messaging.telegram.disconnect",
    "messaging.member.status",
    "messaging.member.connect",
    "messaging.member.set_enabled",
    "messaging.member.approve",
    "messaging.member.reject",
    "messaging.member.remove_user",
    "messaging.member.disconnect",
    "messaging.accounts",
    "messaging.pairing.answer",
    "messaging.slack.status",
    "messaging.slack.connect",
    "messaging.slack.set_enabled",
    "messaging.slack.approve",
    "messaging.slack.reject",
    "messaging.slack.remove_user",
    "messaging.slack.disconnect",
    "messaging.discord.status",
    "messaging.discord.connect",
    "messaging.discord.set_enabled",
    "messaging.discord.approve",
    "messaging.discord.reject",
    "messaging.discord.remove_user",
    "messaging.discord.disconnect",
    "vault.list",
    "vault.add",
    "vault.update",
    "vault.reveal",
    "vault.remove",
    "vault.preview",
    "vault.cancel",
    "vault.import",
    // The conversation view stops the task it shows, by its id (`validate_core_call`). The other
    // methods of the worker stay closed (a task's question is answered by `background.answer`).
    "worker.cancel",
    // ... and runs one that did not finish again, by its id.
    "worker.rerun",
    // Raphael's memory, in the settings (`validate_core_call` checks the name and the text). Named
    // one by one, like the messaging methods: a method added to the memory later stays closed.
    "memory.get",
    "memory.update",
    "memory.clear",
    "memory.summary_clear",
    // The services of the tools, in the settings: what is chosen and whether each key is stored
    // (never a key), and a key put in or taken out of the vault. Named one by one as well.
    "services.status",
    "links.preview",
    "attachments.get",
    "speech.say",
    "speech.voices",
    "speech.models",
    "speech.test",
    "attachments.upload",
    "attachments.info",
    "services.set_key",
    "services.clear_key",
    // The members of the owner's team, their groups and their routines (the 拉斐爾 page's member
    // column and details panel). Named one by one as well; the core checks their params. A member
    // is asked something only by `agent_ask_text`, like Raphael: `agent.ask` stays closed.
    "members.list",
    "conversations.list",
    "conversations.clear",
    "agent.history.delete",
    "messages.search",
    "quota.list",
    "agent.react",
    "agent.computer_choice",
    "agent.computer_suggestion",
    "members.create",
    "members.greet",
    "members.update",
    "members.delete",
    "members.set_primary",
    "members.set_avatar",
    "members.set_cover",
    // A member's picture by its revision: the roster names it and does not carry it.
    "members.picture",
    // One picture candidate from the owner's image model, and what a member delivered (its Library and a file of it).
    "members.avatar_generate",
    "members.library",
    "members.library_file",
    "members.read",
    "members.viewing",
    "members.tool_choices",
    "members.skills.list",
    "members.skills.read",
    "members.skills.import",
    "members.skills.update",
    "members.skills.delete",
    "skills.library.list",
    "skills.library.import",
    // Stops the import the window started under its own id (the core ends the clone or the download and keeps nothing).
    "skills.library.cancel_import",
    "skills.library.update",
    "skills.library.delete",
    "members.commands.list",
    "members.commands.save",
    "members.commands.delete",
    "members.duplicate",
    "members.template",
    "members.template_card",
    "members.template_card_export",
    "members.template_card_publish",
    "members.template_card_share",
    "members.template_card_unshare",
    "connectors.label",
    "connectors.remove_account",
    "members.mark_all_read",
    "members.unread",
    "groups.create",
    "groups.update",
    "groups.delete",
    "routines.list",
    "routines.webhook",
    "routines.create",
    "routines.update",
    "routines.delete",
    "routines.template",
    "routines.runs",
    "routines.run",
    "calendar.add",
    "calendar.update",
    "calendar.delete",
    "rooms.list",
    "rooms.create",
    "rooms.delete",
    "rooms.messages",
    "rooms.react",
    "rooms.thread_open",
    "rooms.send",
    "rooms.stop",
    "rooms.transcribe",
    "rooms.update",
    // The owner's safety rules, in Settings › 拉斐爾 (the core checks the words and the verdict).
    "safety.rules.list",
    "safety.rules.create",
    "safety.rules.update",
    "safety.rules.delete",
    // The questions a background task waits on, as the gold card of a thread shows them, and the
    // owner's answer from that card: the one place such a question is answered
    // (`validate_core_call` checks it names its task and question and says yes or no).
    "background.questions.list",
    "background.waiting.list",
    "background.answer",
];

/// The most a memory document may hold, in characters (the core's limit; it checks it again).
const MEMORY_DOCUMENT_MAX: usize = 64_000;

/// The longest words the search of the conversation takes, in characters (the core's limit too).
const HISTORY_QUERY_MAX: usize = 200;

/// The params of `agent.history.search`: a `query` of words (not blank, at most
/// [`HISTORY_QUERY_MAX`] characters) and, if given, a `limit` that is a whole number of 0 or more
/// (the core clamps it to its own range).
fn validate_history_search(params: &Value) -> Result<(), String> {
    let words = params.get("query").and_then(Value::as_str).map(str::trim);
    if !words.is_some_and(|words| (1..=HISTORY_QUERY_MAX).contains(&words.chars().count())) {
        return Err(format!(
            "agent.history.search needs a query of 1 to {HISTORY_QUERY_MAX} characters"
        ));
    }
    match params.get("limit") {
        None | Some(Value::Null) => Ok(()),
        Some(limit) if limit.as_u64().is_some() => Ok(()),
        Some(_) => Err("agent.history.search takes a whole number as its limit".to_owned()),
    }
}

/// The params of a memory method: for `memory.update`, the `text` of the document within the limit
/// and the `revision` of the copy it was made from, if given.
fn validate_memory_call(method: &str, params: &Value) -> Result<(), String> {
    if method != "memory.update" {
        return Ok(());
    }
    match params.get("text").and_then(Value::as_str) {
        Some(text) if text.chars().count() <= MEMORY_DOCUMENT_MAX => {}
        Some(_) => return Err("記憶太長了".to_owned()),
        None => return Err("memory.update needs the text of the document".to_owned()),
    }
    match params.get("revision") {
        None | Some(Value::Null) | Some(Value::String(_)) => Ok(()),
        Some(_) => Err("memory.update takes the revision memory.get gave".to_owned()),
    }
}

/// Whether the main window may call `m` on the core: the history, the dictionary, the brain's
/// settings (the `languages` setting too), the key, the status, the usage numbers, OpenRouter's
/// catalog of models with their prices, the list of languages, the record of the conversations
/// with Raphael, the plugins (the store, the servers the user connects and whether each of their tools is on),
/// stopping a background task, the owner's safety rules, the questions a background task waits on
/// and the answer to one, and the few device methods the settings page needs. Everything else
/// is refused, the dictation methods and the ones that ask Raphael something above all.
/// The text of a failed call for the window: `[code] message`. A generated picture's failure is acted on (a button to
/// the image model, the key it needs, try again later), so for that call alone the kind and the place to fix it follow
/// as JSON, and nothing else the core's handler put in `data`.
pub fn window_error(method: &str, err: &crate::rpc::RpcError) -> String {
    let text = err.to_string();
    if method == "settings.get" && err.code == 1008 && err.message == "database_recovery" {
        let data = err.data.as_ref();
        let mut safe = json!({
            "database": data.and_then(|value| value.get("database")).and_then(Value::as_str),
            "backup": data.and_then(|value| value.get("backup")).and_then(Value::as_str),
        });
        if data
            .and_then(|value| value.get("reason"))
            .and_then(Value::as_str)
            == Some("backup")
        {
            safe["reason"] = json!("backup");
        }
        return format!("{text} {safe}");
    }
    if method != "members.avatar_generate" {
        return text;
    }
    fn word(value: Option<&Value>) -> Option<&str> {
        value.and_then(Value::as_str).filter(|word| {
            !word.is_empty()
                && word.len() <= 64
                && word
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "_-:.".contains(c))
        })
    }
    let Some(data) = err.data.as_ref() else {
        return text;
    };
    let Some(kind) = word(data.get("kind")) else {
        return text;
    };
    let missing = data.get("missing");
    let safe = json!({
        "kind": kind,
        "repair": word(missing.and_then(|m| m.get("repair"))),
        "resource": word(missing.and_then(|m| m.get("resource"))),
    });
    format!("{text} {safe}")
}

pub fn is_allowed_method(m: &str) -> bool {
    ALLOWED_METHODS.contains(&m)
        || ALLOWED_PREFIXES
            .iter()
            .any(|prefix| m.strip_prefix(prefix).is_some_and(|rest| !rest.is_empty()))
}

/// Checks a few values of `settings.set` before the core sees them: a monthly limit of 0 or more
/// and a history retention of at least one day, which the core only type-checks; and a cleanup
/// model, a background task's cost cap and a speech-to-text engine, which the core checks as well
/// (each model against OpenRouter's list), so that the settings page gets these refusals in its
/// own words. `Err` says what is wrong. The window's `worker.cancel` and `worker.rerun` must name
/// their task, the memory's methods a memory by a name that is one, with a text within the
/// limits, the search of the conversation its words and a whole limit, and the answer to a question
/// of the background its task, its question and a yes or a no (`validate_background_answer`). Other
/// calls pass.
pub fn validate_core_call(method: &str, params: &Value) -> Result<(), String> {
    if method == "worker.cancel" {
        // Without an id the core stops whichever task runs: the window stops only the one it shows.
        return match params.get("task_id").and_then(Value::as_u64) {
            Some(_) => Ok(()),
            None => Err("worker.cancel needs the task_id of the task to stop".to_owned()),
        };
    }
    if method == "worker.rerun" {
        return match params.get("task_id").and_then(Value::as_u64) {
            Some(_) => Ok(()),
            None => Err("worker.rerun needs the task_id of the task to run again".to_owned()),
        };
    }
    if method == "background.answer" {
        return validate_background_answer(params);
    }
    if method.starts_with("memory.") {
        return validate_memory_call(method, params);
    }
    if method == "agent.history.search" {
        return validate_history_search(params);
    }
    if method != "settings.set" {
        return Ok(());
    }
    let (Some(key), Some(value)) = (
        params.get("key").and_then(Value::as_str),
        params.get("value"),
    ) else {
        return Ok(()); // the core refuses it
    };
    let fine = match key {
        // null is 不設上限 (Settings › 用量): no monthly limit at all.
        "monthly_limit_usd" => value.is_null() || value.as_f64().is_some_and(|limit| limit >= 0.0),
        "history_retention_days" => value.as_i64().is_some_and(|days| days >= 1),
        "cleanup_model" => value.as_str().is_some_and(|model| !model.trim().is_empty()),
        "worker_cost_cap_usd" => value.as_f64().is_some_and(|cap| {
            [0.1, 0.2, 0.5, 1.0]
                .iter()
                .any(|ok| (cap - ok).abs() < 1e-9)
        }),
        "stt_engine" => value
            .as_str()
            .is_some_and(|engine| ["cloud", "local"].contains(&engine)),
        _ => true,
    };
    if fine {
        return Ok(());
    }
    Err(match key {
        "monthly_limit_usd" => "每月上限要是 0 以上的數字",
        "history_retention_days" => "歷史紀錄至少要保留 1 天",
        "stt_engine" => "語音轉文字只能選雲端或本機",
        "worker_cost_cap_usd" => "背景任務的花費上限只能是 0.10、0.20、0.50 或 1.00 美元",
        _ => "沒有指定整理用的模型",
    }
    .to_owned())
}

/// The params of `background.answer`: the task's whole id, the question's id (a short word of
/// letters, digits, `-` and `_`, as the core makes them: [`is_question_id`]) and `approved`, true
/// or false. A `source` other than this window's ("app") is refused here as the core refuses it:
/// the answer to a question of the background is given at this computer, in the app, alone.
fn validate_background_answer(params: &Value) -> Result<(), String> {
    if params.get("task_id").and_then(Value::as_u64).is_none() {
        return Err("background.answer needs the task_id of the task that waits".to_owned());
    }
    if !params
        .get("question_id")
        .and_then(Value::as_str)
        .is_some_and(is_question_id)
    {
        return Err("background.answer needs the question_id of the question".to_owned());
    }
    if !params.get("approved").is_some_and(Value::is_boolean) {
        return Err("background.answer needs approved, true or false".to_owned());
    }
    match params.get("source") {
        None => Ok(()),
        Some(source) if source.as_str() == Some("app") => Ok(()),
        Some(_) => Err("a question of the background is answered in the app alone".to_owned()),
    }
}

/// Passes `method` on to the core and returns its answer. Fails with the core's own error (code
/// and message), or with `Raphael's core is not running`.
#[tauri::command]
pub async fn core_call(
    app: AppHandle,
    webview: Webview,
    method: String,
    mut params: Value,
) -> Result<Value, String> {
    require_main(&webview)?;
    if !is_allowed_method(&method) {
        return Err(format!("the main window may not call {method}"));
    }
    validate_core_call(&method, &params)?;
    // macOS: the settings page's meter never opens the microphone before the owner has allowed it, so
    // macOS's question never comes up while they only change a key (`microphone_ask` asks it).
    #[cfg(target_os = "macos")]
    if method == "audio.monitor"
        && params.get("on").and_then(Value::as_bool) == Some(true)
        && crate::macos::permissions::microphone()
            != crate::macos::permissions::Microphone::Authorized
    {
        return Err("the microphone is not allowed for this app".to_owned());
    }
    #[cfg(debug_assertions)]
    if crate::startup_journey() && method == "rooms.list" {
        static FIRST_READ: AtomicBool = AtomicBool::new(true);
        let first = FIRST_READ.swap(false, Ordering::SeqCst);
        if first
            && std::env::var_os("RAPHAEL_TEST_NATIVE_ROOMS_FAIL_FIRST")
                .is_some_and(|value| value == "1")
        {
            crate::webview_power::startup_trace("rooms_first_read_failed");
            return Err(CORE_NOT_RUNNING.into());
        }
    }
    // The window can load before the app has started the core; its first calls wait for it.
    let mut waited = 0;
    let core = loop {
        if let Some(core) = app.try_state::<Arc<CoreProcess>>() {
            break core;
        }
        if waited == 50 {
            return Err(CORE_NOT_RUNNING.into());
        }
        waited += 1;
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    };
    let method = if method == "dictionary.correct" {
        // Learning asks the cleanup model, which costs; only while the owner has it on.
        let on = match app.try_state::<DeviceStore>() {
            Some(store) => store.get().await.auto_learn,
            None => false,
        };
        if !on {
            return Ok(json!({"learned": []}));
        }
        params = crate::learned::composer_params(params)?;
        "dictionary.learn".to_owned()
    } else {
        method
    };
    let monitor = (method == "audio.monitor")
        .then(|| params.get("on").and_then(Value::as_bool))
        .flatten();
    let result = core
        .call(&method, params)
        .await
        .map_err(|err| window_error(&method, &err))?;
    if method == "dictionary.learn" {
        let words = result
            .get("learned")
            .and_then(Value::as_array)
            .map(|words| {
                words
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let language = app
            .try_state::<LanguageCell>()
            .map(|cell| cell.get())
            .unwrap_or_else(|| "zh-TW".to_owned());
        crate::learned::publish(
            &app,
            &words,
            result.get("undo").and_then(Value::as_str),
            &language,
        );
    }
    if let Some(on) = monitor {
        MONITORING.store(on, Ordering::Relaxed);
    }
    Ok(result)
}

/// Return only the folder explicitly chosen by the owner; cancelling changes nothing.
#[tauri::command]
pub async fn pick_output_folder(
    app: AppHandle,
    webview: Webview,
) -> Result<Option<String>, String> {
    require_main(&webview)?;
    let window = webview.window();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        app.dialog()
            .file()
            .set_parent(&window)
            .blocking_pick_folder()
            .map(|chosen| {
                chosen
                    .into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|_| "invalid folder location".to_owned())
            })
            .transpose()
    })
    .await
    .map_err(|err| format!("a background task failed: {err}"))?
}

/// The file or folder the owner chose in one panel; cancelling changes nothing. macOS: the system's open panel takes both at
/// once. Elsewhere the system's dialog takes files or folders, never both, so it takes a file: the core imports the folder that
/// holds a SKILL.md (or any file of a skill's folder) and opens a ZIP, and a folder is dragged in.
#[tauri::command]
pub async fn pick_import_source(
    app: AppHandle,
    webview: Webview,
) -> Result<Option<String>, String> {
    require_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        let (sender, receiver) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = sender.send(crate::macos::open_panel::pick_file_or_folder());
        })
        .map_err(|err| format!("the panel could not open: {err}"))?;
        tauri::async_runtime::spawn_blocking(move || receiver.recv())
            .await
            .map_err(|err| format!("a background task failed: {err}"))?
            .map_err(|_| "the panel closed without an answer".to_owned())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let window = webview.window();
        tauri::async_runtime::spawn_blocking(move || {
            use tauri_plugin_dialog::DialogExt;
            app.dialog()
                .file()
                .set_parent(&window)
                .blocking_pick_file()
                .map(|chosen| {
                    chosen
                        .into_path()
                        .map(|path| path.to_string_lossy().into_owned())
                        .map_err(|_| "invalid file location".to_owned())
                })
                .transpose()
        })
        .await
        .map_err(|err| format!("a background task failed: {err}"))?
    }
}

/// Member recipes cross only an owner-selected file, never a caller-supplied path.
#[tauri::command]
pub async fn member_template_file(
    app: AppHandle,
    webview: Webview,
    action: String,
    text: String,
) -> Result<Option<String>, String> {
    require_main(&webview)?;
    if !matches!(action.as_str(), "open" | "save") || text.len() > 512 * 1024 {
        return Err("invalid member template request".to_owned());
    }
    let window = webview.window();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let picker = app
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter("Raphael member", &[template_file::EXTENSION]);
        let chosen = if action == "open" {
            picker.blocking_pick_file()
        } else {
            picker
                .set_file_name("colleague.raphael-member")
                .blocking_save_file()
        };
        let Some(chosen) = chosen else {
            return Ok(None);
        };
        let path = chosen
            .into_path()
            .map_err(|_| "invalid template location".to_owned())?;
        if path.extension().and_then(|ext| ext.to_str()) != Some(template_file::EXTENSION) {
            return Err("choose a .raphael-member file".to_owned());
        }
        if action == "save" {
            std::fs::write(path, text).map_err(|_| "could not save member template".to_owned())?;
            Ok(Some(String::new()))
        } else {
            template_file::read(&path).map(Some)
        }
    })
    .await
    .map_err(|err| format!("a background task failed: {err}"))?
}

/// The text of the template file the app was opened with, once (`template_file`): what the owner double-clicked in the
/// file manager. The window shows its import review; it names no path.
#[tauri::command]
pub fn member_template_pending(webview: Webview) -> Result<Option<String>, String> {
    require_main(&webview)?;
    Ok(template_file::take())
}

/// Shows the files of a publish request the app prepared in the file manager, at the owner's press. The window names only
/// the folder's 16 characters (`folder_id` of the answer to a publish); the core finds the file by them and by nothing else,
/// so a press never opens a place the window chose.
#[tauri::command]
pub async fn show_template_export(
    app: AppHandle,
    webview: Webview,
    folder_id: String,
) -> Result<(), String> {
    require_main(&webview)?;
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    let result = core
        .call(
            "members.template",
            json!({"action": "folder", "folder_id": folder_id}),
        )
        .await
        .map_err(|_| "folder unavailable".to_owned())?;
    let found = result
        .get("path")
        .and_then(Value::as_str)
        .ok_or("folder unavailable")?;
    show_in_folder(found)
}

// ---------- questions to Raphael from the window ----------

/// The longest question the composer may send, in characters (`TYPED_MAX_CHARS` of
/// pages/agent.ts, which counts an attached file too). The core takes any length; this only keeps
/// one message between the window and the app within reason.
pub const TYPED_MAX_CHARS: usize = 100_000;

/// "拉斐爾現在無法回答問題": there is no controller (the core did not start) or it is gone.
const AGENT_OFF: &str = "拉斐爾現在無法回答問題";

/// The most images and PDFs one typed question may take (`MAX_ATTACHMENTS` of the core's
/// services/attachments.py, and `ATTACH_MAX` of pages/agent.ts).
pub const TYPED_MAX_ATTACHMENTS: usize = 20;

/// A typed question as it is asked: its words without the blanks around them, or why it is not
/// asked (nothing to ask, or too long). With files (`with_files`), no words at all is a question
/// too, which the core reads as 「看這個」.
pub fn typed_question_with(text: &str, with_files: bool) -> Result<&str, String> {
    let text = text.trim();
    if text.is_empty() && !with_files {
        return Err("沒有要問的內容".to_owned());
    }
    if text.chars().count() > TYPED_MAX_CHARS {
        return Err("問題太長了".to_owned());
    }
    Ok(text)
}

/// Whether `id` may be the id of one of the core's questions (a UUID today): a short word of
/// letters, digits, `-` and `_`. Anything else never reaches the controller.
pub fn is_question_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// The images and PDFs of a typed question as they go on: at most [`TYPED_MAX_ATTACHMENTS`], each
/// an object of three strings, `name`, `mime` and `data`. Everything else about them (the types,
/// the sizes, the bytes) is the core's to check; a list that is not even this is refused here.
pub fn typed_attachments(attachments: Option<Vec<Value>>) -> Result<Vec<Value>, String> {
    let attachments = attachments.unwrap_or_default();
    if attachments.len() > TYPED_MAX_ATTACHMENTS {
        return Err("附加的檔案太多了".to_owned());
    }
    let whole = |item: &Value| {
        ["name", "mime", "data"]
            .iter()
            .all(|key| item.get(key).is_some_and(Value::is_string))
            && item.get("stored_id").is_none_or(|id| {
                id.as_str().is_some_and(|id| {
                    id.len() <= 45
                        && id.bytes().all(|byte| {
                            byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'.'
                        })
                })
            })
    };
    if !attachments.iter().all(whole) {
        return Err("附加的檔案無法讀取".to_owned());
    }
    Ok(attachments)
}

/// Whether a question names the quick destination (`agent.ask {destination: "quick"}`): the only one it may name. The page's typed words never do.
pub fn typed_quick(destination: Option<&str>) -> Result<bool, String> {
    match destination {
        None => Ok(false),
        Some(crate::dictation::QUICK_DESTINATION) => Ok(true),
        Some(_) => Err("invalid destination".to_owned()),
    }
}

/// The quote is data, never appended to the owner's question by the shell.
pub fn typed_quote(quote: Option<Value>) -> Result<Option<Value>, String> {
    let Some(quote) = quote else {
        return Ok(None);
    };
    let bounded = |key: &str, max: usize| {
        quote
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|text| !text.trim().is_empty() && text.chars().count() <= max)
    };
    if !bounded("text", 20_000) || !bounded("author", 256) {
        return Err("invalid quote".to_owned());
    }
    Ok(Some(
        json!({"text": quote["text"], "author": quote["author"]}),
    ))
}

/// Asks Raphael a question typed in the composer, with optional images/PDFs and a selected
/// passage as separate bounded context (never logged), or, with a `member_id`
/// that is not 0, the member whose thread it was typed in (a member is reached only this way, with
/// the source `app`). It goes the way a spoken one goes once its words are heard (`agent.ask` with
/// the source `app`; the overlay shows the answer and any YES/NO question), and the call settles
/// when the turn is over, its answer in the history or its failure shown. `destination` is
/// `"quick"` or none (the page names none: Raphael has one conversation, and the quick ask is the key's). Refused while
/// Raphael is busy with a recording or another question.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri receives each named argument separately from IPC.
pub async fn agent_ask_text(
    app: AppHandle,
    webview: Webview,
    text: String,
    attachments: Option<Vec<Value>>,
    member_id: Option<u64>,
    request_id: Option<String>,
    replace_turn_id: Option<u64>,
    quote: Option<Value>,
    conversation_id: Option<u64>,
    destination: Option<String>,
    intent: Option<String>,
) -> Result<(), String> {
    require_main(&webview)?;
    if request_id.as_deref().is_some_and(|id| !is_question_id(id)) {
        return Err("invalid request id".to_owned());
    }
    let quick = typed_quick(destination.as_deref())?;
    let attachments = typed_attachments(attachments)?;
    let quote = typed_quote(quote)?;
    let text = typed_question_with(&text, !attachments.is_empty())?;
    let desk = app
        .try_state::<DeskHandle>()
        .map(|desk| desk.inner().clone())
        .ok_or(AGENT_OFF)?;
    let turn = desk
        .0
        .ask_conversation(TypedQuestion {
            intent,
            text,
            attachments,
            member: member_id.unwrap_or(0),
            request_id,
            replace_turn_id,
            quote,
            conversation_id,
            quick,
        })
        .map_err(|_| "拉斐爾正在忙，請稍後再問".to_owned())?;
    // The page waits for the turn, so that it knows when to stop waiting for its answer.
    if let Err(err) = turn.await {
        log::warn!("a typed question's task ended badly: {err}");
    }
    Ok(())
}

/// The composer's voice button ends its recording with words, files or a quote in the composer: they
/// are held for the question being recorded and go to `agent.ask` with the words that are said, the
/// way [`agent_ask_text`] carries them. Answers whether that recording took them (false: none is
/// being made in that conversation, and the composer keeps what it holds).
#[tauri::command]
pub fn agent_voice_composed(
    app: AppHandle,
    webview: Webview,
    text: String,
    attachments: Option<Vec<Value>>,
    member_id: Option<u64>,
    conversation_id: u64,
    quote: Option<Value>,
) -> Result<bool, String> {
    require_main(&webview)?;
    let attachments = typed_attachments(attachments)?;
    let quote = typed_quote(quote)?;
    let text = typed_question_with(&text, true)?.to_owned();
    let desk = app
        .try_state::<DeskHandle>()
        .map(|desk| desk.inner().clone())
        .ok_or(AGENT_OFF)?;
    Ok(desk.0.voice_composed(
        member_id.unwrap_or(0),
        conversation_id,
        VoiceExtra {
            text,
            attachments,
            quote,
        },
    ))
}

/// The YES/NO question that waits for its answer now, if one does (the page's card when the page
/// opens after it was asked), with the time it has left as its `timeout_ms`.
#[tauri::command]
pub fn agent_question_open(app: AppHandle, webview: Webview) -> Result<Option<AskPrompt>, String> {
    require_main(&webview)?;
    Ok(app
        .try_state::<DeskHandle>()
        .and_then(|desk| desk.0.open_question()))
}

/// Stop and remove a named owner message, leaving any newer request alone.
#[tauri::command]
pub async fn agent_retract(
    app: AppHandle,
    webview: Webview,
    session_id: String,
    member_id: u64,
    turn_id: Option<u64>,
) -> Result<Value, String> {
    require_main(&webview)?;
    if !is_question_id(&session_id) {
        return Err("invalid request id".to_owned());
    }
    let desk = app
        .try_state::<DeskHandle>()
        .map(|desk| desk.inner().clone())
        .ok_or(AGENT_OFF)?;
    desk.0
        .retract(session_id, member_id, turn_id)
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| err.to_string())
}

/// The page's card answers the question `id` (YES when `approved`), as the overlay's buttons do:
/// the controller takes it only for the question that is open now, and the YES to one that cannot
/// be undone only after the long press. The window must have the focus: the person clicked in it.
#[tauri::command]
pub fn agent_question_answer(
    app: AppHandle,
    webview: Webview,
    id: String,
    approved: bool,
    always: Option<bool>,
    drafts: Option<Vec<Value>>,
    groups: Option<Vec<Value>>,
) -> Result<(), String> {
    require_main(&webview)?;
    if !is_question_id(&id) {
        return Err("這個問題已經結束了".to_owned());
    }
    if !webview.window().is_focused().unwrap_or(false) {
        return Err("請先回到拉斐爾的視窗再回答".to_owned());
    }
    let answers = app.try_state::<ConfirmSender>().ok_or(AGENT_OFF)?;
    answers
        .0
        .send(Confirmation {
            id,
            approved,
            in_app: true,
            always: approved && always == Some(true),
            drafts: if approved { drafts } else { None },
            groups: if approved { groups } else { None },
        })
        .map_err(|_| AGENT_OFF.to_owned())
}

/// The main window says whether it shows the 拉斐爾 page now (see [`AGENT_PAGE`]).
#[tauri::command]
pub fn agent_page_shown(webview: Webview, shown: bool) -> Result<(), String> {
    require_main(&webview)?;
    AGENT_PAGE.store(shown, Ordering::SeqCst);
    Ok(())
}

/// Whether the main window said it shows the 拉斐爾 page (see [`AGENT_PAGE`]). Whether the window
/// itself is in front is for the caller to find out.
pub fn agent_page_on_screen() -> bool {
    AGENT_PAGE.load(Ordering::SeqCst)
}

// ---------- events ----------

/// A whole number out of JSON, which may have written it as 380000000.0.
fn whole(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| {
        value
            .as_f64()
            .filter(|number| number.is_finite() && *number >= 0.0)
            .map(|number| number as u64)
    })
}

fn model_role(value: &serde_json::Value) -> Option<String> {
    let role = value.as_str()?;
    matches!(role, "answer" | "quick" | "cleanup" | "stt").then(|| role.to_owned())
}

/// The event for a notification from the core, if the main window wants it: the loudness of the
/// microphone while it is monitored, the progress of a model download, a turn of the conversations
/// and a background task that moved on. The loudness of a dictation (it has a `session_id`) is the
/// overlay's and not the meter's.
pub fn main_event_from(notification: &Notification, monitoring: bool) -> Option<MainEvent> {
    let params = &notification.params;
    match notification.method.as_str() {
        CORE_READY | CORE_RESTARTED => Some(MainEvent::CoreReady),
        CORE_DOWN => Some(MainEvent::SetupMissing {
            missing: json!({"requirement": "startup", "resource": "app", "state": "broken", "repair": null}),
        }),
        "audio.level" => {
            if !monitoring || !params.get("session_id").is_none_or(Value::is_null) {
                return None;
            }
            let level = params.get("level")?.as_f64()?;
            Some(MainEvent::Level {
                value: level.clamp(0.0, 1.0) as f32,
            })
        }
        "models.progress" => Some(MainEvent::ModelProgress {
            name: params.get("name")?.as_str()?.to_owned(),
            done: whole(params.get("done")?)?,
            total: whole(params.get("total")?)?,
        }),
        "skills.import_progress" => {
            let step = params.get("step")?.as_str()?;
            if !matches!(step, "fetch" | "read" | "install") {
                return None;
            }
            Some(MainEvent::SkillImportProgress {
                import_id: params.get("import_id")?.as_str()?.to_owned(),
                step: step.to_owned(),
                done: params.get("done").and_then(whole),
                total: params.get("total").and_then(whole),
            })
        }
        "member.activity" => {
            let state = params.get("state")?.as_str()?;
            if !matches!(
                state,
                "thinking"
                    | "working"
                    | "searching"
                    | "computer"
                    | "waiting"
                    | "blocked"
                    | "done"
                    | "error"
                    | "idle"
            ) {
                return None;
            }
            Some(MainEvent::MemberActivity {
                member_id: params.get("member_id")?.as_u64()?,
                state: state.to_owned(),
                label: params
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
            })
        }
        "agent.turn" => Some(MainEvent::AgentTurn {
            turn_id: params.get("turn_id")?.as_u64()?,
            member_id: params.get("member_id").and_then(Value::as_u64).unwrap_or(0),
        }),
        "routines.changed" => Some(MainEvent::RoutinesChanged {
            member_id: params.get("member_id")?.as_u64()?,
        }),
        "calendar.changed" => Some(MainEvent::CalendarChanged),
        "rooms.changed" => Some(MainEvent::RoomsChanged {
            room_id: params.get("room_id")?.as_u64()?,
        }),
        "members.changed" => Some(MainEvent::MembersChanged),
        "conversations.changed" => Some(MainEvent::ConversationsChanged {
            member_id: params.get("member_id").and_then(Value::as_u64).unwrap_or(0),
        }),
        "quota.changed" => Some(MainEvent::QuotaChanged),
        "quota.warning" => {
            let provider = params.get("provider")?.as_str()?;
            let period = params.get("period")?.as_str()?;
            let remaining = params.get("remaining_percent")?.as_f64()?;
            if !matches!(provider, "codex" | "claude" | "gemini")
                || !matches!(
                    period,
                    "fiveHour" | "weekly" | "weeklyOpus" | "weeklySonnet"
                )
                || !(0.0..=100.0).contains(&remaining)
            {
                return None;
            }
            Some(MainEvent::QuotaWarning {
                provider: provider.to_owned(),
                period: period.to_owned(),
                remaining_percent: remaining,
                resets_at: params.get("resets_at").and_then(Value::as_u64),
            })
        }
        "action_mode.changed" => Some(MainEvent::ActionModeChanged),
        "providers.changed" => Some(MainEvent::ProvidersChanged),
        "keychain.refused" => Some(MainEvent::KeychainRefused),
        "settings.changed" => Some(MainEvent::SettingsChanged),
        "integrations.changed" | "connectors.changed" => Some(MainEvent::ConnectionsChanged),
        "brains.changed" => Some(MainEvent::BrainsChanged),
        "memory.changed" => {
            let space = match params.get("space") {
                None => None,
                Some(value) => match value.as_str()? {
                    "own" | "shared" => Some(value.as_str()?.to_owned()),
                    _ => return None,
                },
            };
            Some(MainEvent::MemoryChanged {
                member_id: params.get("member_id")?.as_u64()?,
                space,
            })
        }
        "worker.changed" => Some(MainEvent::WorkerChanged {
            task_id: params.get("task_id")?.as_u64()?,
            state: params.get("state")?.as_str()?.to_owned(),
            running: params.get("running")?.as_bool()?,
        }),
        "integrations.device_code" => {
            let verification_uri = params.get("verification_uri")?.as_str()?;
            if !verification_uri.starts_with("https://") {
                return None;
            }
            Some(MainEvent::DeviceCode {
                catalog_id: params.get("catalog_id")?.as_str()?.to_owned(),
                name: params.get("name")?.as_str()?.to_owned(),
                user_code: params.get("user_code")?.as_str()?.to_owned(),
                verification_uri: verification_uri.to_owned(),
                expires_in: whole(params.get("expires_in")?)?,
            })
        }
        "integrations.device_done" => Some(MainEvent::DeviceDone {
            catalog_id: params.get("catalog_id")?.as_str()?.to_owned(),
        }),
        "models.filled" => {
            let source = params.get("source")?.as_str()?;
            let roles = params.get("roles")?.as_array()?;
            if !(1..=200).contains(&source.chars().count()) || !(1..=4).contains(&roles.len()) {
                return None;
            }
            let roles = roles.iter().map(model_role).collect::<Option<Vec<_>>>()?;
            if roles
                .iter()
                .enumerate()
                .any(|(i, role)| roles[..i].contains(role))
            {
                return None;
            }
            Some(MainEvent::ModelsFilled {
                source: source.to_owned(),
                roles,
            })
        }
        "models.missing" => Some(MainEvent::ModelMissing {
            role: model_role(params.get("role")?)?,
        }),
        "connectors.lost" => {
            let id = params.get("id")?.as_str()?;
            let slug = id.strip_prefix("composio:")?;
            let name = params.get("name")?.as_str()?;
            let valid = !slug.is_empty()
                && slug.len() <= 100
                && slug
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-');
            if !valid || name.is_empty() || name.chars().count() > 200 {
                return None;
            }
            Some(MainEvent::ConnectionLost {
                id: id.to_owned(),
                name: name.to_owned(),
            })
        }
        _ => None,
    }
}

/// The page calls this once and receives the events on `channel`. A page that calls it again (it
/// was reloaded) replaces the one before. Until the core is there the page hears the app's own
/// events, such as the tray's.
#[tauri::command]
pub async fn main_events(
    app: AppHandle,
    webview: Webview,
    channel: Channel<MainEvent>,
) -> Result<(), String> {
    require_main(&webview)?;
    // A page that subscribes is a new page: a practice of the one before is over, and the page it
    // showed is gone until the new one says what it shows.
    PRACTICE.store(false, Ordering::SeqCst);
    AGENT_PAGE.store(false, Ordering::SeqCst);
    PAGE.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .subscribe(channel.clone());
    // Autostart begins hidden; wait until the page has loaded before suspending its webview.
    if let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) {
        let active =
            window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
        crate::webview_power::main_active(&window, active);
    }
    let forwarder = tauri::async_runtime::spawn(async move {
        // The window can load before the app has started the core. Such a page still has to hear
        // from it, so wait for the core rather than leave the page deaf until it reloads.
        let core = loop {
            if let Some(core) = app.try_state::<Arc<CoreProcess>>() {
                break core.inner().clone();
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        };
        let mut notifications = core.subscribe_page();
        loop {
            match notifications.recv().await {
                Ok(notification) => {
                    let monitoring = MONITORING.load(Ordering::Relaxed);
                    if let Some(event) = main_event_from(&notification, monitoring) {
                        if event == MainEvent::CoreReady {
                            crate::webview_power::startup_trace("CoreReady_sent");
                        }
                        if channel.send(event).is_err() {
                            break; // the page is gone
                        }
                    }
                }
                // The core sends the loudness many times a second, and one of them is as good
                // as another.
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => break,
            }
        }
    });
    let old = FORWARDER
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .replace(forwarder);
    if let Some(old) = old {
        old.abort();
    }
    Ok(())
}

// ---------- the device settings ----------

/// What changing the device settings does outside the settings file.
pub trait Effects: Send + Sync {
    /// Registers new hotkeys. The hotkey thread answers within 2 s, so this must not hold up the
    /// async runtime.
    fn bindings(&self, bindings: &Bindings) -> impl Future<Output = Result<(), String>> + Send;
    /// Tells the core which microphone to use (`None`: the system's default).
    fn microphone(&self, name: Option<&str>) -> impl Future<Output = Result<(), String>> + Send;
    /// Starts Raphael with Windows, or no longer does.
    fn autostart(&self, on: bool) -> Result<(), String>;
    /// Resizes the overlay's emblem and changes its subtitles and the interface language it is
    /// told.
    fn overlay(&self, emblem_px: u32, subtitles: Subtitles, language: &str);
    /// Changes the theme of the main window's frame.
    fn theme(&self, appearance: Appearance);
    /// Hands the dictation mode to the controller. A dictation that is under way is not touched:
    /// the new mode applies from the next one.
    fn dictation_mode(&self, mode: DictationMode);
    /// Hands the interface language to the controller, which shows its notices in it.
    fn ui_language(&self, language: &str);
    /// Turns the learning from the owner's corrections on or off (`learn::LearnSwitch`).
    fn auto_learn(&self, on: bool);
    /// Draws the tray menu again: it names the microphone in use and speaks the interface
    /// language.
    fn tray_menu(&self);
}

fn bindings_of(settings: &DeviceSettings) -> Bindings {
    Bindings {
        dictation: settings.dictation_keys.clone(),
        paste_last: settings.paste_last_keys.clone(),
        agent: settings.agent_keys.clone(),
        tidy: settings.tidy_keys.clone(),
    }
}

/// Makes `new` happen where it differs from `old`. The steps that can fail come first: if one
/// does, the ones before it are undone and nothing has changed. (The ones that cannot fail, the
/// overlay and the theme, come last.)
pub async fn apply_changes<E: Effects>(
    effects: &E,
    old: &DeviceSettings,
    new: &DeviceSettings,
) -> Result<(), String> {
    let bindings_changed = old.dictation_keys != new.dictation_keys
        || old.paste_last_keys != new.paste_last_keys
        || old.agent_keys != new.agent_keys
        || old.tidy_keys != new.tidy_keys;
    let microphone_changed = old.microphone != new.microphone;

    if bindings_changed {
        effects.bindings(&bindings_of(new)).await?;
    }
    let put_back_bindings = async || {
        if bindings_changed && let Err(err) = effects.bindings(&bindings_of(old)).await {
            log::error!("could not put the old hotkeys back: {err}");
        }
    };
    if microphone_changed && let Err(err) = effects.microphone(new.microphone.as_deref()).await {
        put_back_bindings().await;
        return Err(err);
    }
    if old.autostart != new.autostart
        && let Err(err) = effects.autostart(new.autostart)
    {
        if microphone_changed && let Err(err) = effects.microphone(old.microphone.as_deref()).await
        {
            log::error!("could not put the old microphone back: {err}");
        }
        put_back_bindings().await;
        return Err(err);
    }
    if old.emblem_size != new.emblem_size
        || old.subtitles != new.subtitles
        || old.ui_language != new.ui_language
    {
        effects.overlay(new.emblem_size, new.subtitles, &new.ui_language);
    }
    if old.appearance != new.appearance {
        effects.theme(new.appearance);
    }
    if old.dictation_mode != new.dictation_mode {
        effects.dictation_mode(new.dictation_mode);
    }
    if old.ui_language != new.ui_language {
        effects.ui_language(&new.ui_language);
    }
    if old.auto_learn != new.auto_learn {
        effects.auto_learn(new.auto_learn);
    }
    if microphone_changed || old.ui_language != new.ui_language {
        effects.tray_menu();
    }
    Ok(())
}

/// Changes the device settings by `patch`, applies what changed and saves. Nothing changes if the
/// patch is wrong or a step fails. The patches are applied one at a time.
pub async fn set_device_settings<E: Effects>(
    store: &DeviceStore,
    effects: &E,
    patch: &Value,
) -> Result<DeviceSettings, String> {
    change_device_settings(store, effects, |_| Ok(patch.clone())).await
}

/// Changes the device settings by the patch `make` writes from them as they are, while they are
/// locked: two changes that each build on the settings (an app added to the always-allowed list,
/// another taken off) never undo each other, as a patch computed from an older read would.
async fn change_device_settings<E: Effects>(
    store: &DeviceStore,
    effects: &E,
    make: impl FnOnce(&DeviceSettings) -> Result<Value, String>,
) -> Result<DeviceSettings, String> {
    let mut current = store.lock().await;
    let old = current.clone();
    let patch = make(&old)?;
    let mut new = old.clone();
    new.apply_patch(&patch)?;
    if new == old {
        return Ok(new);
    }
    apply_changes(effects, &old, &new).await?;
    *current = new.clone();
    // The settings are in force now; if the file cannot be written, they are lost at the next
    // start, and the page says so.
    new.save(store.path()).map_err(|err| {
        log::error!("could not save {}: {err}", store.path().display());
        format!("設定已經生效，但無法存檔：{err}")
    })?;
    Ok(new)
}

/// Changes the microphone exactly as the settings page does (`device_settings_set` with a
/// `microphone`), for the tray's menu. `None` is the system's default.
pub async fn set_microphone(app: &AppHandle, name: Option<&str>) -> Result<(), String> {
    let store = app
        .try_state::<DeviceStore>()
        .ok_or("the device settings are not loaded")?;
    let effects = AppEffects { app: app.clone() };
    set_device_settings(&store, &effects, &json!({ "microphone": name })).await?;
    Ok(())
}

/// Adds an app to the ones Raphael may always operate (the 「一律允許」 of the question about it),
/// as the settings page would with `device_settings_set`, for the shell's half of a run
/// (`computer`). An app that is on the list already is left as it is.
pub async fn allow_computer_app(app: &AppHandle, exe: &str, name: &str) -> Result<(), String> {
    let entry = crate::device_settings::ComputerApp {
        exe: exe.to_owned(),
        name: crate::computer::policy::clean(name, 60),
    };
    if !entry.is_valid() {
        return Err("this app cannot be kept".to_owned());
    }
    let store = app
        .try_state::<DeviceStore>()
        .ok_or("the device settings are not loaded")?;
    let effects = AppEffects { app: app.clone() };
    change_device_settings(&store, &effects, |now| {
        let mut apps = now.computer_apps.clone();
        if apps.iter().any(|known| known.exe == entry.exe) {
            return Ok(json!({}));
        }
        apps.push(entry);
        Ok(json!({ "computer_apps": apps }))
    })
    .await?;
    Ok(())
}

/// Takes the app `exe` off the ones Raphael may always operate, from the list as it is when the
/// settings are locked (an app that is not on it changes nothing), and returns the settings.
pub async fn remove_computer_app<E: Effects>(
    store: &DeviceStore,
    effects: &E,
    exe: &str,
) -> Result<DeviceSettings, String> {
    change_device_settings(store, effects, |now| {
        let apps: Vec<_> = now
            .computer_apps
            .iter()
            .filter(|known| known.exe != exe)
            .cloned()
            .collect();
        Ok(json!({ "computer_apps": apps }))
    })
    .await
}

/// Takes one app off the always-allowed list of 電腦操作 (its trash button) and returns all the
/// device settings afterwards. One app at a time, under the settings' lock: a whole list the page
/// computed could put back an app that another quick removal took away.
#[tauri::command]
pub async fn device_computer_app_remove(
    app: AppHandle,
    webview: Webview,
    store: State<'_, DeviceStore>,
    exe: String,
) -> Result<DeviceSettings, String> {
    require_main(&webview)?;
    remove_computer_app(&store, &AppEffects { app }, &exe).await
}

/// The device settings as they are now.
#[tauri::command]
pub async fn device_settings_get(
    webview: Webview,
    store: State<'_, DeviceStore>,
) -> Result<DeviceSettings, String> {
    require_main(&webview)?;
    Ok(store.get().await)
}

/// Changes some of the device settings (`patch` is an object with the fields to change) and
/// returns all of them as they are afterwards.
#[tauri::command]
pub async fn device_settings_set(
    app: AppHandle,
    webview: Webview,
    store: State<'_, DeviceStore>,
    patch: Value,
) -> Result<DeviceSettings, String> {
    require_main(&webview)?;
    set_device_settings(&store, &AppEffects { app }, &patch).await
}

/// The effects on the running app.
struct AppEffects {
    app: AppHandle,
}

impl AppEffects {
    /// The hotkey service, if the keyboard hook started.
    fn hotkeys(&self) -> Result<Arc<HotkeyService>, String> {
        self.app
            .try_state::<Arc<HotkeyService>>()
            .map(|hotkeys| Arc::clone(&hotkeys))
            .ok_or_else(|| "全域快捷鍵沒有啟動，現在無法變更快捷鍵".to_owned())
    }
}

impl Effects for AppEffects {
    async fn bindings(&self, bindings: &Bindings) -> Result<(), String> {
        let hotkeys = self.hotkeys()?;
        let bindings = bindings.clone();
        // `update_bindings` waits for the hotkey thread's answer, up to 2 s.
        run_blocking(move || hotkeys.update_bindings(&bindings)).await
    }

    async fn microphone(&self, name: Option<&str>) -> Result<(), String> {
        let Some(core) = self.app.try_state::<Arc<CoreProcess>>() else {
            // Nothing to tell: the choice is sent when the core is there.
            log::warn!("the microphone is saved, but the core is not running to be told");
            return Ok(());
        };
        microphone_outcome(core.call("audio.set_device", json!({ "name": name })).await)
    }

    fn autostart(&self, on: bool) -> Result<(), String> {
        if crate::native_journey() {
            return Ok(());
        }
        let launcher = self.app.autolaunch();
        let result = if on {
            // Always: it writes the path of the exe that is running, which may have moved.
            launcher.enable()
        } else if launcher.is_enabled().unwrap_or(true) {
            launcher.disable()
        } else {
            Ok(())
        };
        result.map_err(|err| {
            format!(
                "無法{}開機自動啟動：{err}",
                if on { "開啟" } else { "關閉" }
            )
        })
    }

    fn overlay(&self, emblem_px: u32, subtitles: Subtitles, language: &str) {
        match self.app.try_state::<Arc<Overlay>>() {
            Some(overlay) => overlay.apply_settings(emblem_px, subtitles.as_str(), language),
            None => log::warn!("there is no overlay to resize"),
        }
    }

    fn theme(&self, appearance: Appearance) {
        let Some(window) = self.app.get_webview_window(crate::MAIN_WINDOW) else {
            return;
        };
        let theme = match appearance {
            Appearance::System => None,
            Appearance::Light => Some(tauri::Theme::Light),
            Appearance::Dark => Some(tauri::Theme::Dark),
        };
        if let Err(err) = window.set_theme(theme) {
            log::warn!("could not set the theme of the main window: {err}");
        }
        // The colour behind the page follows the theme, so a resize or a show never flashes the other one.
        crate::paint_backdrop(&window);
        if let Some(overlay) = self.app.get_webview_window(crate::OVERLAY_WINDOW)
            && let Err(err) = overlay.set_theme(theme)
        {
            log::warn!("could not set the theme of the overlay window: {err}");
        }
    }

    fn dictation_mode(&self, mode: DictationMode) {
        match self.app.try_state::<ModeCell>() {
            Some(cell) => cell.set(mode),
            None => log::warn!("there is no dictation controller to hand the mode to"),
        }
    }

    fn ui_language(&self, language: &str) {
        match self.app.try_state::<LanguageCell>() {
            Some(cell) => cell.set(language),
            None => log::warn!("there is no dictation controller to hand the language to"),
        }
    }

    fn auto_learn(&self, on: bool) {
        match self.app.try_state::<crate::learn::LearnSwitch>() {
            Some(switch) => switch.set(on),
            None => log::warn!(
                "there is no learner to turn {}",
                if on { "on" } else { "off" }
            ),
        }
    }

    fn tray_menu(&self) {
        // The redraw reads the settings, so it waits here for this change to be saved.
        crate::tray::refresh(&self.app);
    }
}

/// What the core's answer to `audio.set_device` means for the settings change. A core that is
/// down is not a failure: the saved choice is sent when it is back (`watch_core`). A core that
/// does not answer is one: it may or may not have switched, so the change is refused and the page
/// says so.
fn microphone_outcome(reply: Result<Value, RpcError>) -> Result<(), String> {
    match reply {
        Ok(_) => Ok(()),
        Err(err) if err.code == CORE_EXITED => {
            log::warn!("the microphone is saved, but the core could not be told: {err}");
            Ok(())
        }
        Err(err) if err.code == TIMEOUT => {
            log::warn!("the core did not answer audio.set_device: {err}");
            Err("無法切換麥克風：核心沒有回應，請稍後再試".to_owned())
        }
        Err(err) => Err(format!("無法切換麥克風：{}", err.message)),
    }
}

/// Runs `work` on a thread meant for blocking work, so that waiting for it does not hold up the
/// async runtime.
async fn run_blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| format!("a background task failed: {err}"))?
}

// ---------- hotkeys and the keyboard ----------

/// Focused-main-webview fallback. The worker applies the same pause/cancel state as the hook.
/// A key-up synthesized on blur is allowed so hold mode cannot get stuck after focus moves.
#[tauri::command]
pub fn window_hotkey(
    webview: Webview,
    hotkeys: State<'_, Arc<HotkeyService>>,
    kind: WindowHotkey,
    member_id: Option<u64>,
    conversation_id: Option<u64>,
    destination: Option<String>,
) -> Result<(), String> {
    require_main(&webview)?;
    if let (WindowHotkey::AgentDown, Some(conversation)) = (kind, conversation_id) {
        return hotkeys.conversation_voice(
            member_id.unwrap_or(0),
            conversation,
            typed_quick(destination.as_deref())?,
        );
    }
    if matches!(kind, WindowHotkey::AgentDown) && member_id.is_some() {
        return Err("the composer must name its conversation before recording".into());
    }
    hotkeys.window_hotkey(kind)
}

/// Pauses (`true`) or resumes (`false`) the dictation hotkeys, so that the settings page can
/// record a new one.
#[tauri::command]
pub fn hotkeys_pause(app: AppHandle, webview: Webview, paused: bool) -> Result<(), String> {
    require_main(&webview)?;
    let hotkeys = app
        .try_state::<Arc<HotkeyService>>()
        .ok_or("全域快捷鍵沒有啟動")?;
    hotkeys.set_paused(paused);
    Ok(())
}

/// Starts (`true`) or ends (`false`) the first-run guide's practice of the keys: they are reported
/// as `MainEvent::Hotkey` and start nothing, so that a lesson can show a key being pressed without
/// recording a thing. Unlike `hotkeys_pause` the keys are still heard.
#[tauri::command]
pub fn hotkeys_practice(webview: Webview, on: bool) -> Result<(), String> {
    require_main(&webview)?;
    PRACTICE.store(on, Ordering::SeqCst);
    Ok(())
}

/// The guided tour's practice of the quick-ask keys, once they all went down: Raphael's emblem appears in its corner and
/// answers with 《`prefix`。`text`》, then vanishes, exactly as a real answer does. Nothing is recorded and nothing is
/// asked; the practice keeps the keys from starting a real question meanwhile.
#[tauri::command]
pub fn overlay_rehearse(
    app: AppHandle,
    webview: Webview,
    prefix: String,
    text: String,
) -> Result<(), String> {
    require_main(&webview)?;
    let overlay = app
        .try_state::<Arc<Overlay>>()
        .ok_or("the overlay is not running")?;
    crate::overlay::OverlayApi::say(overlay.inner().as_ref(), &prefix, &text);
    Ok(())
}

/// Whether the privacy settings of Windows let desktop apps use the microphone, and if not, which
/// switch is off (`system`, `user` or `desktop_apps`). On macOS, whether the person allowed this
/// app the microphone: `user` when they said no, `system` when a profile forbids it; a question
/// not answered yet is asked now (the answer counts from the next recording).
#[tauri::command]
pub fn mic_access(webview: Webview) -> Result<MicAccess, String> {
    require_main(&webview)?;
    #[cfg(windows)]
    {
        Ok(mic_access::microphone_access(&mic_access::WindowsConsent))
    }
    #[cfg(target_os = "macos")]
    {
        use crate::macos::permissions::{self, Microphone};
        let blocked_by = match permissions::microphone() {
            Microphone::Denied => Some(mic_access::Blocker::User),
            Microphone::Restricted => Some(mic_access::Blocker::System),
            Microphone::Authorized => None,
            Microphone::NotDetermined => {
                std::thread::spawn(|| {
                    permissions::request_microphone(std::time::Duration::from_secs(120));
                });
                None
            }
        };
        Ok(MicAccess {
            allowed: blocked_by.is_none(),
            blocked_by,
        })
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Ok(MicAccess {
            allowed: true,
            blocked_by: None,
        })
    }
}

/// The few addresses the main window may open in the browser: the page is not trusted with a
/// general "open this link". The last ones are the privacy settings' pages: Windows' microphone
/// page, and macOS's microphone, accessibility, input monitoring and screen recording panes.
const OPENABLE_LINKS: [&str; 10] = [
    "https://t.me/BotFather",
    "https://api.slack.com/apps",
    "https://discord.com/developers/applications",
    "https://github.com/login/device",
    "https://github.com/settings/applications",
    "ms-settings:privacy-microphone",
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
];

fn is_openable_link(url: &str) -> bool {
    OPENABLE_LINKS.contains(&url)
}

/// Provider links must come from the core's registry, never from an arbitrary page address.
fn is_provider_docs_link(url: &str, registry: &Value) -> bool {
    if url.bytes().any(|c| c <= b' ' || c == 127) {
        return false;
    }
    let Ok(parsed) = tauri::Url::parse(url) else {
        return false;
    };
    parsed.scheme() == "https"
        && parsed.host_str().is_some()
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && registry
            .get("kinds")
            .and_then(Value::as_array)
            .is_some_and(|kinds| {
                kinds
                    .iter()
                    .any(|kind| kind.get("docs_url").and_then(Value::as_str) == Some(url))
            })
}

/// Opens a fixed app link or an exact provider documentation URL in the default browser.
#[tauri::command]
pub async fn open_link(app: AppHandle, webview: Webview, url: String) -> Result<(), String> {
    require_main(&webview)?;
    if !is_openable_link(&url) {
        let core = app
            .try_state::<Arc<CoreProcess>>()
            .ok_or(CORE_NOT_RUNNING)?;
        let registry = core
            .call("providers.kinds", json!({}))
            .await
            .map_err(|err| err.to_string())?;
        if !is_provider_docs_link(&url, &registry) {
            return Err("that link may not be opened".to_owned());
        }
    }
    launch_link(&url)
}

fn is_external_url(url: &str) -> bool {
    if url.len() > 8192 || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    let Ok(parsed) = tauri::Url::parse(url) else {
        return false;
    };
    if parsed.scheme() == "mailto" {
        let lower = url.to_ascii_lowercase();
        return !parsed.path().is_empty()
            && !parsed.path().starts_with('/')
            && parsed.host_str().is_none()
            && !lower.contains("%0a")
            && !lower.contains("%0d");
    }
    matches!(parsed.scheme(), "http" | "https")
        && parsed.host_str().is_some()
        && parsed.username().is_empty()
        && parsed.password().is_none()
}

/// Open a stored copy by opaque ID. The core resolves it inside its attachment folder.
#[tauri::command]
pub async fn open_attachment(app: AppHandle, webview: Webview, id: String) -> Result<(), String> {
    require_main(&webview)?;
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    let result = core
        .call("attachments.path", json!({"id": id}))
        .await
        .map_err(|_| "attachment unavailable".to_owned())?;
    let path = result
        .get("path")
        .and_then(Value::as_str)
        .ok_or("attachment unavailable")?;
    launch_link(path)
}

/// Put a stored attachment on the clipboard as a file, for the owner's 「複製」 on a file or picture in a message. The core
/// stays the authority over what an ID is and makes the copy under the name it was sent with (`name` is the one shown,
/// used when the store kept none); the shell puts only that one file on the clipboard.
#[tauri::command]
pub async fn copy_attachment(
    app: AppHandle,
    webview: Webview,
    id: String,
    name: Option<String>,
) -> Result<(), String> {
    require_main(&webview)?;
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    let result = core
        .call("attachments.copy", json!({"id": id, "name": name}))
        .await
        .map_err(|_| "attachment unavailable".to_owned())?;
    let path = result
        .get("path")
        .and_then(Value::as_str)
        .ok_or("attachment unavailable")?
        .to_owned();
    #[cfg(windows)]
    {
        let owner = webview
            .window()
            .hwnd()
            .map_err(|e| format!("no window to copy from: {e}"))?
            .0 as isize;
        crate::paste::copy_clipboard_files(owner, &[path.as_str()])
    }
    #[cfg(target_os = "macos")]
    {
        crate::macos::pasteboard::copy_file(&path)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = path;
        Err("copying a file is not supported on this system".to_owned())
    }
}

/// Resolve an opaque stored ID and grant the main window that one file under the `raphael-media`
/// protocol. The core stays the authority over what an ID is; Rust only serves the exact file and
/// servable type it named, and the window gets the ID back to build a stable, cacheable URL from.
#[tauri::command]
pub async fn attachment_source(
    app: AppHandle,
    webview: Webview,
    id: String,
) -> Result<String, String> {
    require_main(&webview)?;
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    let result = core
        .call("attachments.path", json!({"id": id}))
        .await
        .map_err(|_| "attachment unavailable")?;
    let path = result
        .get("path")
        .and_then(Value::as_str)
        .ok_or("attachment unavailable")?;
    let grants = app
        .try_state::<crate::media_protocol::MediaGrants>()
        .ok_or("attachment unavailable")?;
    if !grants.allow(&id, path, result.get("mime").and_then(Value::as_str)) {
        return Err("attachment unavailable".to_owned());
    }
    Ok(id)
}

/// Open a checked file at the owner's press. The core resolves team handles and authored paths;
/// folders and files outside the readable set are revealed in the file manager.
#[tauri::command]
pub async fn open_team_file(
    app: AppHandle,
    webview: Webview,
    path: String,
    member_id: Option<u64>,
) -> Result<(), String> {
    require_main(&webview)?;
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    let result = core
        .call(
            "computer.team_file",
            json!({"path": path, "member_id": member_id}),
        )
        .await
        .map_err(|_| "file unavailable".to_owned())?;
    let found = result
        .get("path")
        .and_then(Value::as_str)
        .ok_or("file unavailable")?;
    if result.get("reads").and_then(Value::as_bool) == Some(true)
        || result.get("opens_folder").and_then(Value::as_bool) == Some(true)
    {
        return launch_link(found);
    }
    show_in_folder(found)
}

/// Open a file a member delivered (its Library) at the owner's press. The core resolves only a handle of that member's
/// Library to a checked file of a type it opens (`members.library_file`); anything else is refused there.
#[tauri::command]
pub async fn open_library_file(
    app: AppHandle,
    webview: Webview,
    member_id: u64,
    id: String,
) -> Result<(), String> {
    require_main(&webview)?;
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    let result = core
        .call(
            "members.library_file",
            json!({"member_id": member_id, "id": id}),
        )
        .await
        .map_err(|_| "file unavailable".to_owned())?;
    let found = result
        .get("path")
        .and_then(Value::as_str)
        .ok_or("file unavailable")?;
    launch_link(found)
}

/// The largest file a report is saved as (`FILE_BYTES` of the core's agent/report_page.py).
const REPORT_FILE_MAX: usize = 2 * 1024 * 1024;

/// Saves a report the owner shares as one HTML file and shows it selected in its folder.
/// The window gives the page's id and the document it drew of it; the core checks both, names the file after the page
/// and writes it in the owner's output folder, or in Downloads (`pages.export`), so no path comes from the window.
/// The file is saved even where its folder cannot be shown.
#[tauri::command]
pub async fn report_save(
    app: AppHandle,
    webview: Webview,
    id: String,
    html: String,
) -> Result<Value, String> {
    require_main(&webview)?;
    if id.is_empty() || id.len() > 128 || html.len() > REPORT_FILE_MAX {
        return Err("invalid report file".to_owned());
    }
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    let downloads = app
        .path()
        .download_dir()
        .ok()
        .map(|dir| dir.to_string_lossy().into_owned());
    let saved = core
        .call(
            "pages.export",
            json!({"id": id, "html": html, "downloads": downloads}),
        )
        .await
        .map_err(|err| err.to_string())?;
    let path = saved
        .get("path")
        .and_then(Value::as_str)
        .ok_or("report file unavailable")?;
    if let Err(error) = show_in_folder(path) {
        log::warn!("the saved report could not be shown in its folder: {error}");
    }
    Ok(json!({"place": saved.get("place"), "folder": saved.get("folder")}))
}

fn show_in_folder(path: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{path}\""))
            .spawn()
            .map(|_| ())
            .map_err(|err| err.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        // Finder opens the folder with the file selected.
        std::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|err| err.to_string())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = path;
        Err("showing a file is only available on Windows and macOS".to_owned())
    }
}

fn native_learned_forward_allowed(label: &str, lifecycle_journey: bool) -> bool {
    lifecycle_journey && label == "learned"
}

/// A sign-in in the browser has finished: the owner's way back is this window coming to the front.
#[tauri::command]
pub fn main_window_forward(webview: Webview) -> Result<(), String> {
    // The isolated lifecycle journey must wake the main page from a webview that never suspends.
    let lifecycle_journey = crate::native_journey()
        && std::env::var_os("RAPHAEL_TEST_NATIVE_WINDOW_LIFECYCLE")
            .is_some_and(|value| value == "1");
    if !native_learned_forward_allowed(webview.label(), lifecycle_journey) {
        require_main(&webview)?;
    }
    crate::show_main_window(webview.app_handle());
    Ok(())
}

/// The text on the clipboard, for a paste button of the main window. WKWebView does not let the
/// page read the clipboard, so on macOS the page asks the shell; WebView2 lets it read it itself.
#[tauri::command]
pub fn clipboard_text(webview: Webview) -> Result<String, String> {
    require_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        Ok(crate::macos::pasteboard::text().unwrap_or_default())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("the page reads the clipboard itself on this system".to_owned())
    }
}

/// Open a web address or a mail draft at the main window's request.
#[tauri::command]
pub fn open_external_url(webview: Webview, url: String) -> Result<(), String> {
    require_main(&webview)?;
    if !is_external_url(&url) {
        return Err("that link may not be opened".to_owned());
    }
    launch_link(&url)
}

pub(crate) fn launch_link(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", url])
            .spawn()
            .map(|_| ())
            .map_err(|err| err.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        // `--` keeps an address or a file name from ever being read as an option of `open`.
        std::process::Command::new("/usr/bin/open")
            .arg("--")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|err| err.to_string())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = url;
        Err("opening links is only available on Windows and macOS".to_owned())
    }
}

/// macOS: what the owner decided about the microphone for this app, read without asking: `allowed`,
/// `undecided`, `denied` or `restricted`. `None` on Windows, whose meter opens it as before. The
/// settings page listens to the microphone only when it is allowed.
#[tauri::command]
pub fn microphone_permission(webview: Webview) -> Result<Option<&'static str>, String> {
    require_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        use crate::macos::permissions::{self, Microphone};
        Ok(Some(match permissions::microphone() {
            Microphone::Authorized => "allowed",
            Microphone::NotDetermined => "undecided",
            Microphone::Denied => "denied",
            Microphone::Restricted => "restricted",
        }))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(None)
    }
}

/// Whether macOS lets the app use Accessibility (the global keys, pasting and tidying), read without
/// asking; `None` where there is no such permission (Windows). The settings page shows its note while it
/// is `false`, the one place the owner finds it again after Deny: without it no global key is heard, so
/// no paste or tidy fails to say so.
#[tauri::command]
pub fn accessibility_access(webview: Webview) -> Result<Option<bool>, String> {
    require_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        Ok(Some(crate::macos::permissions::accessibility(false)))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(None)
    }
}

/// macOS: the settings page's 測試麥克風, pressed by the owner: macOS's own question, once, and its
/// answer (at most two minutes are waited for). Whether the microphone may be used now. Windows has
/// no such question: true.
#[tauri::command]
pub async fn microphone_ask(webview: Webview) -> Result<bool, String> {
    require_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(|| {
            crate::macos::permissions::request_microphone(std::time::Duration::from_secs(120))
        })
        .await
        .map_err(|err| format!("the microphone question failed: {err}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(true)
    }
}

/// Whether the keyboard layout in use has an AltGr key, which is the Right Alt key. A hotkey on
/// Right Alt then gets in the way of typing some characters. On macOS, whether the layout needs
/// Option to type plain characters it has on no other key (`@` on a German keyboard), which a
/// hotkey on Right Option gets in the way of in the same way.
#[tauri::command]
pub fn keyboard_has_altgr(webview: Webview) -> Result<bool, String> {
    require_main(&webview)?;
    #[cfg(windows)]
    {
        Ok(layout_has_altgr(foreground_layout()))
    }
    #[cfg(target_os = "macos")]
    {
        Ok(crate::macos::keys::layout_needs_option())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Ok(false)
    }
}

/// The most characters of the owner's clipboard the desktop viewer pastes into a member's computer.
const PASTE_MAX_CHARS: usize = 1_000_000;

/// The text on the owner's clipboard, for the viewer's paste into a member's computer. The page asks only while the owner
/// holds the screen's control; the text goes back to that page and is neither logged nor kept. `None` when it holds no
/// text, too much of it, or on a system other than Windows and macOS.
#[tauri::command]
pub fn owner_clipboard_text(webview: Webview) -> Result<Option<String>, String> {
    require_main(&webview)?;
    #[cfg(windows)]
    {
        crate::paste::read_clipboard_text(PASTE_MAX_CHARS)
    }
    // The Mac's general pasteboard, read as text; as on Windows, none when it holds too much.
    #[cfg(target_os = "macos")]
    {
        Ok(crate::macos::pasteboard::text()
            .filter(|text| !text.is_empty() && text.chars().count() <= PASTE_MAX_CHARS))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Ok(None)
    }
}

/// A number that changes whenever the owner's clipboard does (Windows' clipboard sequence number, the Mac pasteboard's change
/// count), so the viewer's paste can tell whether they copied anything since the member's computer last had their clipboard:
/// if not, the computer pastes its own, which may hold a copy made in it. `None` on other systems.
#[tauri::command]
pub fn owner_clipboard_sequence(webview: Webview) -> Result<Option<i64>, String> {
    require_main(&webview)?;
    #[cfg(windows)]
    {
        Ok(Some(i64::from(crate::paste::clipboard_sequence_number())))
    }
    #[cfg(target_os = "macos")]
    {
        Ok(i64::try_from(crate::macos::pasteboard::current_change_count()).ok())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Ok(None)
    }
}

/// The keyboard layout of the window that has focus: the one the user is typing with.
#[cfg(windows)]
fn foreground_layout() -> windows::Win32::UI::Input::KeyboardAndMouse::HKL {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    // SAFETY: no pointers are passed; there may be no foreground window, and then the layout of
    // this thread is the answer.
    unsafe {
        let window = GetForegroundWindow();
        let thread = if window.0.is_null() {
            0
        } else {
            GetWindowThreadProcessId(window, None)
        };
        GetKeyboardLayout(thread)
    }
}

/// Whether the keyboard layout `hkl` has an AltGr key: whether some key gives a character with
/// Ctrl and Alt held, which is what Windows does for AltGr (it holds the left Ctrl for it). Layouts
/// without AltGr give nothing for that, or a control character.
#[cfg(windows)]
fn layout_has_altgr(hkl: windows::Win32::UI::Input::KeyboardAndMouse::HKL) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MAPVK_VK_TO_VSC, MapVirtualKeyExW, ToUnicodeEx, VK_CONTROL, VK_LCONTROL, VK_MENU, VK_RMENU,
    };

    let mut state = [0u8; 256];
    for key in [VK_CONTROL, VK_LCONTROL, VK_MENU, VK_RMENU] {
        state[usize::from(key.0)] = 0x80; // down
    }
    // The digits, the letters, and the keys for punctuation.
    let keys = (0x30u32..=0x39)
        .chain(0x41..=0x5A)
        .chain(0xBA..=0xC0)
        .chain(0xDB..=0xDF)
        .chain([0xE2]);
    for key in keys {
        // SAFETY: both functions only read their arguments; `buffer` is as long as it says.
        let produced = unsafe {
            let scan = MapVirtualKeyExW(key, MAPVK_VK_TO_VSC, Some(hkl));
            let mut buffer = [0u16; 8];
            // Flag 4: leave the keyboard state alone, which a dead key would change.
            let count = ToUnicodeEx(key, scan, &state, &mut buffer, 4, Some(hkl));
            match usize::try_from(count) {
                Ok(count) => buffer[..count.min(buffer.len())]
                    .iter()
                    .any(|&unit| unit >= 0x20 && unit != 0x7F),
                // Negative: a dead key, which is a character too.
                Err(_) => true,
            }
        };
        if produced {
            return true;
        }
    }
    false
}

// ---------- start ----------

/// Reads `device.json` and puts its store in the app state. Called from `setup` before the main
/// window is made: the window's first read of the device settings must find them. A release
/// build's page once asked before the store existed, read nothing, and a first run opened on the
/// pages instead of the guide. Returns the settings as read.
pub fn load_device_settings(app: &AppHandle) -> DeviceSettings {
    let path = device_settings::settings_path().unwrap_or_else(|err| {
        log::error!("{err}");
        app.path()
            .app_data_dir()
            .map_or_else(|_| std::env::temp_dir(), PathBuf::from)
            .join(FILE_NAME)
    });
    let settings = DeviceSettings::load(&path);
    app.manage(DeviceStore::new(path, settings.clone()));
    settings
}

/// Puts the device settings in force and keeps the core told about the microphone. Called once
/// from `setup`, after the overlay, the core and the hotkeys have been started. The window may
/// already have changed some (its fixed settings): the store's settings now are what is applied,
/// `read` only while a change holds them. It cannot fail: whatever does not work is logged, and
/// the settings page still opens.
pub fn start(app: &AppHandle, read: DeviceSettings) {
    let settings = app.state::<DeviceStore>().try_get().unwrap_or(read);
    apply_saved(app, &settings);
    // The tray's menu was drawn before the settings were known: it names the microphone and
    // speaks the language they chose.
    crate::tray::refresh(app);
    watch_core(app);
}

/// Puts the saved settings in force. Only what differs from how the app starts is applied.
fn apply_saved(app: &AppHandle, settings: &DeviceSettings) {
    let effects = AppEffects { app: app.clone() };
    let fresh = DeviceSettings::default();

    if (
        &settings.dictation_keys,
        &settings.paste_last_keys,
        &settings.agent_keys,
        &settings.tidy_keys,
    ) != (
        &fresh.dictation_keys,
        &fresh.paste_last_keys,
        &fresh.agent_keys,
        &fresh.tidy_keys,
    )
        // Startup is not an async context and nothing else is waiting yet, so this blocks.
        && let Err(err) = effects
            .hotkeys()
            .and_then(|hotkeys| hotkeys.update_bindings(&bindings_of(settings)))
    {
        log::error!("could not use the saved hotkeys: {err}");
    }
    if (
        settings.emblem_size,
        settings.subtitles,
        &settings.ui_language,
    ) != (fresh.emblem_size, fresh.subtitles, &fresh.ui_language)
    {
        effects.overlay(
            settings.emblem_size,
            settings.subtitles,
            &settings.ui_language,
        );
    }
    if settings.appearance != fresh.appearance {
        effects.theme(settings.appearance);
    }
    if settings.dictation_mode != fresh.dictation_mode {
        effects.dictation_mode(settings.dictation_mode);
    }
    if settings.ui_language != fresh.ui_language {
        effects.ui_language(&settings.ui_language);
    }
    if settings.auto_learn != fresh.auto_learn {
        effects.auto_learn(settings.auto_learn);
    }
    // A debug build runs from the target folder; it must not put itself in the registry.
    if !cfg!(debug_assertions)
        && let Err(err) = effects.autostart(settings.autostart)
    {
        log::warn!("{err}");
    }
}

/// Tells the core which microphone to use, and whether the settings page's meter is on: at
/// start, and again each time the core restarts (a new core uses the default microphone and does
/// not monitor). Missed notifications may have held a restart, so they count as one.
fn watch_core(app: &AppHandle) {
    let Some(core) = app.try_state::<Arc<CoreProcess>>() else {
        return;
    };
    let mut notifications = core.subscribe();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        restore_from(&app).await;
        loop {
            match notifications.recv().await {
                Ok(notification) if notification.method == CORE_RESTARTED => {
                    restore_from(&app).await;
                }
                Err(RecvError::Lagged(missed)) => {
                    log::warn!("missed {missed} notifications from the core; telling it again");
                    restore_from(&app).await;
                }
                Ok(_) => {}
                Err(RecvError::Closed) => break,
            }
        }
    });
}

/// [`restore_core`] with the saved microphone and [`MONITORING`].
async fn restore_from(app: &AppHandle) {
    let Some(core) = app.try_state::<Arc<CoreProcess>>() else {
        return;
    };
    let microphone = match app.try_state::<DeviceStore>() {
        Some(store) => store.get().await.microphone,
        None => None,
    };
    restore_core(core.inner().as_ref(), microphone.as_deref(), &MONITORING).await;
    // A new core is the first one that can list the microphones for the tray's menu.
    crate::tray::rescan(app);
}

/// Puts back what a new core does not know. Sends `microphone` (nothing for the default one,
/// which is what a new core starts with), then `audio.monitor` on if the settings page has its
/// meter on (`monitoring`). `monitoring` stays the one record of whether the core monitors: it is
/// cleared if the core refuses, and if the page switched the meter off while the call was on its
/// way, the core is told to stop again.
async fn restore_core<C: CoreApi>(core: &C, microphone: Option<&str>, monitoring: &AtomicBool) {
    if let Some(name) = microphone
        && let Err(err) = core.call("audio.set_device", json!({ "name": name })).await
    {
        log::warn!("could not tell the core which microphone to use: {err}");
    }
    if !monitoring.load(Ordering::Relaxed) {
        return;
    }
    if let Err(err) = core.call("audio.monitor", json!({ "on": true })).await {
        log::warn!("could not switch the meter back on: {err}");
        monitoring.store(false, Ordering::Relaxed);
        return;
    }
    if !monitoring.load(Ordering::Relaxed)
        && let Err(err) = core.call("audio.monitor", json!({ "on": false })).await
    {
        log::warn!("could not switch the meter off: {err}");
    }
}

/// The scheduler's persistent system-awake request is applied on its own OS thread.
#[tauri::command]
pub fn schedule_keep_awake_get(webview: Webview) -> Result<bool, String> {
    require_main(&webview)?;
    crate::schedule_awake::get()
}

#[tauri::command]
pub fn schedule_keep_awake_set(webview: Webview, enabled: bool) -> Result<bool, String> {
    require_main(&webview)?;
    crate::schedule_awake::set(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex;

    // ---- which window may call a command ----

    #[test]
    fn conversation_setup_and_template_card_methods_are_main_window_only() {
        for method in [
            "messaging.pairing.answer",
            "members.template_card",
            "members.template_card_export",
            "members.template_card_publish",
            "members.template_card_share",
            "members.template_card_unshare",
        ] {
            assert!(is_allowed_method(method));
        }
        for method in [
            "messaging.pairing",
            "messaging.pairing.send",
            "members.template_card_delete",
            "members.template_card_publish_extra",
        ] {
            assert!(!is_allowed_method(method));
        }
    }

    #[test]
    fn floating_controls_are_allowlisted_only_for_their_own_passive_windows() {
        for label in ["overlay", "learned"] {
            assert!(floating_controls_allowed(label));
        }
        for label in ["main", "worker", "", "other"] {
            assert!(!floating_controls_allowed(label));
        }
    }

    #[test]
    fn only_the_isolated_lifecycle_journey_can_forward_from_learned() {
        assert!(native_learned_forward_allowed("learned", true));
        assert!(!native_learned_forward_allowed("learned", false));
        for label in ["overlay", "worker", "", "Learned", "learned ", "main"] {
            assert!(!native_learned_forward_allowed(label, true), "{label:?}");
            assert!(!native_learned_forward_allowed(label, false), "{label:?}");
        }
    }

    #[test]
    fn a_command_answers_only_to_the_window_it_belongs_to() {
        assert!(ensure_caller("main", "main").is_ok());
        assert!(ensure_caller("overlay", "overlay").is_ok());
        for label in ["overlay", "", "Main", "main ", "main2"] {
            assert!(ensure_caller(label, "main").is_err(), "{label:?}");
        }
        assert!(ensure_caller("main", "overlay").is_err());
        let refused = ensure_caller("overlay", "main").unwrap_err();
        assert!(refused.contains("overlay"), "{refused}");
    }

    #[test]
    fn every_command_of_the_main_window_checks_who_calls_it() {
        // The commands cannot be called here without a running app, so read their source: each
        // `#[tauri::command]` in this file must begin with the check.
        let source = include_str!("commands.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let mut checked = Vec::new();
        for command in production.split("#[tauri::command]").skip(1) {
            let body = command.split("\n}\n").next().unwrap();
            let name = body
                .split("fn ")
                .nth(1)
                .and_then(|rest| rest.split('(').next())
                .unwrap();
            if name == "floating_controls" {
                let first = body
                    .split("-> Result<(), String> {")
                    .nth(1)
                    .unwrap()
                    .trim_start();
                assert!(first.starts_with("if !floating_controls_allowed(webview.label())"));
                assert!(body.contains("get(webview.label())"));
            } else {
                assert!(
                    body.contains("require_main("),
                    "`{name}` does not check its caller"
                );
            }
            checked.push(name.to_owned());
        }
        checked.sort();
        assert_eq!(
            checked,
            [
                "accessibility_access",
                "agent_ask_text",
                "agent_page_shown",
                "agent_question_answer",
                "agent_question_open",
                "agent_retract",
                "agent_voice_composed",
                "attachment_source",
                "clipboard_text",
                "copy_attachment",
                "core_call",
                "device_computer_app_remove",
                "device_settings_get",
                "device_settings_set",
                "floating_controls",
                "hotkeys_pause",
                "hotkeys_practice",
                "keyboard_has_altgr",
                "main_events",
                "main_window_forward",
                "member_template_file",
                "member_template_pending",
                "mic_access",
                "microphone_ask",
                "microphone_permission",
                "open_attachment",
                "open_external_url",
                "open_library_file",
                "open_link",
                "open_team_file",
                "overlay_rehearse",
                "owner_clipboard_sequence",
                "owner_clipboard_text",
                "pick_import_source",
                "pick_output_folder",
                "report_save",
                "schedule_keep_awake_get",
                "schedule_keep_awake_set",
                "show_template_export",
                "window_hotkey",
            ]
        );
    }

    #[test]
    fn an_attachment_is_granted_to_the_media_protocol_not_the_asset_protocol() {
        // `attachment_source` still checks its caller (it is in the list above), hands back the ID and not the path,
        // and no longer opens a disk path to the window through Tauri's asset protocol.
        let source = include_str!("commands.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let body = production
            .split("pub async fn attachment_source(")
            .nth(1)
            .and_then(|rest| rest.split("\n}\n").next())
            .unwrap();
        assert!(body.contains("require_main(&webview)?"));
        assert!(body.contains("grants.allow("));
        assert!(body.contains("Ok(id)"));
        assert!(!body.contains("asset_protocol_scope"));
        assert!(!body.contains("allow_file"));
    }

    #[test]
    fn a_report_is_saved_through_its_own_command_alone() {
        // `report_save` gives the core the shell's Downloads folder: the window may not call `pages.export` with a
        // folder of its own.
        assert!(!is_allowed_method("pages.export"));
        assert!(is_allowed_method("pages.open"));
        assert!(is_allowed_method("pages.video_base"));
        // The window tells the core which page stands open beside the composer before it sends (a page the member may then change).
        assert!(is_allowed_method("pages.viewing"));
        // And what the owner left on a page, which the core serves back with it (R-PAGE-14).
        assert!(is_allowed_method("pages.state"));
    }

    // ---- the window's own way to Raphael ----

    #[test]
    fn quotes_are_bounded_data_and_do_not_accept_a_malformed_author_or_passage() {
        assert_eq!(typed_quote(None).unwrap(), None);
        let quote = json!({"text":"しかねません", "author":"Teacher"});
        assert_eq!(typed_quote(Some(quote.clone())).unwrap(), Some(quote));
        for bad in [
            json!({}),
            json!({"text":"", "author":"Teacher"}),
            json!({"text":"x", "author":1}),
            json!({"text":"x".repeat(20_001), "author":"Teacher"}),
        ] {
            assert!(typed_quote(Some(bad)).is_err());
        }
    }

    #[test]
    fn a_typed_question_names_the_quick_destination_or_none() {
        assert_eq!(typed_quick(None), Ok(false));
        assert_eq!(typed_quick(Some("quick")), Ok(true));
        for bad in ["", "Quick", "formal", "main"] {
            assert!(typed_quick(Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_typed_question_has_words_and_a_bounded_length() {
        assert_eq!(
            typed_question_with("  明天會下雨嗎？\n", false),
            Ok("明天會下雨嗎？")
        );
        assert!(typed_question_with("", false).is_err());
        assert!(typed_question_with(" \n\t ", false).is_err());
        let longest = "字".repeat(TYPED_MAX_CHARS);
        assert_eq!(typed_question_with(&longest, false), Ok(longest.as_str()));
        assert!(typed_question_with(&format!("{longest}字"), false).is_err());
        // with files, no words is a question too
        assert_eq!(typed_question_with(" ", true), Ok(""));
        assert!(typed_question_with(&format!("{longest}字"), true).is_err());
    }

    #[test]
    fn a_typed_question_takes_at_most_twenty_whole_attachments() {
        let file = json!({"name": "a.png", "mime": "image/png", "data": "iVBORw0KGgo="});
        assert_eq!(typed_attachments(None), Ok(vec![]));
        assert_eq!(
            typed_attachments(Some(vec![file.clone(); 20])),
            Ok(vec![file.clone(); 20])
        );
        assert!(typed_attachments(Some(vec![file.clone(); 21])).is_err());
        assert!(
            typed_attachments(Some(vec![json!({"name": "a.png", "mime": "image/png"})])).is_err()
        );
        assert!(
            typed_attachments(Some(vec![
                json!({"name": "a.png", "mime": "image/png", "data": 7})
            ]))
            .is_err()
        );
        assert!(typed_attachments(Some(vec![json!("C:/Users/me/a.png")])).is_err());
    }

    #[test]
    fn the_main_window_answers_a_background_question_only_as_itself() {
        let id = "0f6d8a52-1c3e-4c2b-9a51-7d1e2f3a4b5c";
        let ok = json!({"task_id": 3, "question_id": id, "approved": true});
        assert!(validate_core_call("background.answer", &ok).is_ok());
        let from_app = json!({"task_id": 3, "question_id": id, "approved": false, "source": "app"});
        assert!(validate_core_call("background.answer", &from_app).is_ok());
        for bad in [
            json!({"question_id": id, "approved": true}),
            json!({"task_id": -1, "question_id": id, "approved": true}),
            json!({"task_id": 3, "approved": true}),
            json!({"task_id": 3, "question_id": "../x", "approved": true}),
            json!({"task_id": 3, "question_id": id, "approved": "yes"}),
            json!({"task_id": 3, "question_id": id, "approved": true, "source": "telegram"}),
        ] {
            assert!(
                validate_core_call("background.answer", &bad).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn cli_brains_are_main_window_methods_and_emit_no_private_payload() {
        for method in ["brains.cli", "brains.cli_login", "brains.cli_disconnect"] {
            assert!(is_allowed_method(method), "{method}");
        }
        assert!(!is_allowed_method("brains.execute"));
        let event = main_event_from(
            &notification("brains.changed", json!({"token": "private"})),
            true,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            json!({"type": "BrainsChanged"})
        );
    }

    #[test]
    fn connector_change_events_never_forward_private_payloads() {
        let event = main_event_from(
            &notification(
                "connectors.changed",
                json!({"key": "private", "mail": "private"}),
            ),
            true,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            json!({"type": "ConnectionsChanged"})
        );
    }

    #[test]
    fn providers_are_main_window_methods_and_emit_an_empty_change_event() {
        for method in [
            "providers.kinds",
            "providers.list",
            "providers.add",
            "providers.update",
            "providers.remove",
            "providers.test",
            "providers.models",
        ] {
            assert!(is_allowed_method(method), "{method}");
        }
        for method in [
            "providers",
            "providers.proxy",
            "providers.request",
            "providers.models.extra",
        ] {
            assert!(!is_allowed_method(method), "{method}");
        }
        let event = main_event_from(
            &notification("providers.changed", json!({"key": "private"})),
            true,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            json!({"type": "ProvidersChanged"})
        );
    }

    #[test]
    fn a_refused_keychain_reaches_the_window_without_anything_else() {
        assert!(is_allowed_method("keychain.ask_again"));
        assert!(!is_allowed_method("keychain.read"));
        let event = main_event_from(
            &notification("keychain.refused", json!({"service": "private"})),
            true,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            json!({"type": "KeychainRefused"})
        );
    }

    #[test]
    fn the_main_window_manages_the_members_by_their_names_only() {
        for method in [
            "members.unread",
            "members.skills.list",
            "members.skills.read",
            "members.skills.import",
            "members.skills.update",
            "members.skills.delete",
            "skills.library.list",
            "skills.library.import",
            "skills.library.cancel_import",
            "skills.library.update",
            "skills.library.delete",
            "members.commands.list",
            "members.commands.save",
            "members.commands.delete",
            "members.duplicate",
            "members.mark_all_read",
            "members.list",
            "members.create",
            "members.update",
            "members.delete",
            "members.set_primary",
            "members.set_avatar",
            "members.set_cover",
            "members.picture",
            "members.read",
            "members.viewing",
            "members.tool_choices",
            "groups.create",
            "groups.update",
            "groups.delete",
            "routines.list",
            "routines.webhook",
            "routines.create",
            "routines.update",
            "routines.delete",
            "routines.template",
            "routines.run",
        ] {
            assert!(is_allowed_method(method), "{method}");
        }
        for method in [
            "members.",
            "members",
            "members.skills.run",
            "members.commands.execute",
            "member.notice",
            "members.ask",
            "groups.",
            "routines.execute",
            "Members.list",
        ] {
            assert!(!is_allowed_method(method), "{method}");
        }
    }

    #[test]
    fn the_main_window_reads_and_sets_the_services_by_their_names_only() {
        for method in ["services.status", "services.set_key", "services.clear_key"] {
            assert!(is_allowed_method(method), "{method}");
        }
        for method in [
            "services.",
            "services",
            "services.get_key",
            "Services.status",
        ] {
            assert!(!is_allowed_method(method), "{method}");
        }
    }

    #[test]
    fn a_question_is_answered_only_by_an_id_that_could_be_one() {
        for id in ["c-1", "6f1c2a9e-4b7d-4c1e-9f3a-2d5b8e7c0a11", "a_b"] {
            assert!(is_question_id(id), "{id}");
        }
        for id in ["", "a b", "../x", "c-1\n", "問", &"a".repeat(65), "x;y"] {
            assert!(!is_question_id(id), "{id:?}");
        }
    }

    #[test]
    fn the_window_hears_a_question_open_and_close() {
        let prompt = AskPrompt {
            member_id: None,
            conversation_id: None,
            always: None,
            drafts: None,
            groups: None,
            id: "c-1".to_owned(),
            tier: crate::overlay::Tier::T3,
            prefix: "問".to_owned(),
            text: "要寄出這封信嗎？".to_owned(),
            yes: "寄出".to_owned(),
            no: "取消".to_owned(),
            timeout_ms: 30_000,
        };
        assert_eq!(
            serde_json::to_value(MainEvent::from(QuestionNews::Open(Box::new(prompt)))).unwrap(),
            json!({
                "type": "AgentQuestion", "id": "c-1", "tier": "T3", "prefix": "問",
                "text": "要寄出這封信嗎？", "yes": "寄出", "no": "取消", "timeout_ms": 30_000,
            })
        );
        assert_eq!(
            serde_json::to_value(MainEvent::from(QuestionNews::Closed("c-1".to_owned()))).unwrap(),
            json!({ "type": "AgentQuestionClosed", "id": "c-1" })
        );
    }

    // ---- which methods the window may call ----

    #[test]
    fn only_main_window_methods_are_allowed() {
        assert!(is_allowed_method("history.list") && is_allowed_method("audio.monitor"));
        assert!(
            !is_allowed_method("dictation.start") && !is_allowed_method("brain.finalize_dictation")
        );
    }

    #[test]
    // The owner's Settings reads one entry's values to show them masked behind an eye (vault.reveal); nothing lists or
    // exports values in bulk.
    fn vault_owner_methods_reveal_one_entry_and_never_export_values() {
        for method in [
            "vault.list",
            "vault.add",
            "vault.update",
            "vault.reveal",
            "vault.remove",
            "vault.preview",
            "vault.cancel",
            "vault.import",
        ] {
            assert!(is_allowed_method(method), "{method}");
        }
        for method in [
            "vault",
            "vault.",
            "vault.get",
            "vault.read",
            "vault.values",
            "vault.export",
            "vault.execute",
        ] {
            assert!(!is_allowed_method(method), "{method}");
        }
    }

    #[test]
    fn desktop_viewer_exposes_only_named_main_window_operations() {
        assert!(is_allowed_method("computer.teach"));
        assert!(!is_allowed_method("computer.teach_input"));
        assert!(is_allowed_method("computer.message_paths"));
        assert!(!is_allowed_method("computer.team_file"));
        for method in [
            "computer.viewer_status",
            "computer.viewer_open",
            "computer.viewer_renew",
            "computer.viewer_control",
            "computer.viewer_close",
            "computer.viewer_clipboard",
            "computer.viewer_put_file",
            "computer.lifecycle",
            "computer.wallpaper",
        ] {
            assert!(is_allowed_method(method));
        }
        assert!(!is_allowed_method("computer.viewer_credentials"));
        assert!(!is_allowed_method("computer.viewer_exec"));
        assert!(ensure_caller("overlay", crate::MAIN_WINDOW).is_err());
    }

    #[test]
    fn usage_is_a_named_read_of_the_main_window_only() {
        assert!(is_allowed_method("home.overview"));
        assert!(validate_core_call("home.overview", &json!({"tz": "Asia/Taipei"})).is_ok());
        // The usage page reads the allowances and, in 用量 › 分析, the analytics; the runs and CSV reads stay closed.
        for retired in ["usage.runs", "usage.export", "usage.clear"] {
            assert!(!is_allowed_method(retired), "{retired}");
        }
        assert!(is_allowed_method("usage.allowances"));
        assert!(is_allowed_method("usage.analytics"));
        assert!(validate_core_call("usage.analytics", &json!({"range": "30d"})).is_ok());
        assert!(ensure_caller(crate::MAIN_WINDOW, crate::MAIN_WINDOW).is_ok());
        assert!(ensure_caller("overlay", crate::MAIN_WINDOW).is_err());
        assert!(ensure_caller("worker", crate::MAIN_WINDOW).is_err());
    }

    #[test]
    fn the_main_window_reads_the_conversations_but_never_asks_raphael() {
        // The record of the conversations is the main window's to read and clear...
        for method in [
            "agent.history.list",
            "agent.history.search",
            "agent.history.clear",
        ] {
            assert!(is_allowed_method(method), "{method}");
        }
        // ...and the questions are the controller's alone: the main window cannot ask, approve
        // or cancel anything on Raphael's behalf.
        for method in [
            "agent.ask",
            "agent.confirm",
            "agent.cancel",
            "agent.",
            "agent",
            "agent.history",
            "agent.history.",
            "agent.historyx",
            "agent.historyx.list",
            "xagent.history.list",
            "Agent.history.list",
            " agent.history.list",
        ] {
            assert!(!is_allowed_method(method), "{method:?}");
        }
    }

    #[test]
    fn the_main_window_reaches_the_memory_by_its_four_methods_only() {
        for method in [
            "memory.get",
            "memory.update",
            "memory.clear",
            "memory.summary_clear",
        ] {
            assert!(is_allowed_method(method), "{method}");
        }
        for method in [
            "memory.",
            "memory",
            "memory.write",
            "memory.list",
            "memory.create",
            "memory.delete",
            "memory.move",
            "memory.reflect",
            "memory.listx",
            "Memory.list",
            " memory.list",
            "xmemory.list",
        ] {
            assert!(!is_allowed_method(method), "{method:?}");
        }
    }

    #[test]
    fn the_memory_methods_have_their_params_checked() {
        let ok = |method: &str, params: Value| validate_core_call(method, &params).is_ok();
        assert!(ok("memory.get", json!({})));
        assert!(ok("memory.get", json!({"space": "shared", "member_id": 3})));
        assert!(ok("memory.clear", json!({"space": "own", "member_id": 3})));
        assert!(ok("memory.summary_clear", json!({})));
        assert!(ok(
            "memory.update",
            json!({"text": "主人住在台北。", "revision": "abc", "space": "own", "member_id": 3})
        ));
        assert!(ok("memory.update", json!({"text": ""})));
        assert!(ok(
            "memory.update",
            json!({"text": "長".repeat(64_000), "revision": null})
        ));
        for params in [
            json!({}),
            json!({"text": 5}),
            json!({"text": "長".repeat(64_001)}),
            json!({"text": "x", "revision": 5}),
        ] {
            assert!(
                validate_core_call("memory.update", &params).is_err(),
                "{params}"
            );
        }
    }

    #[test]
    fn the_main_window_may_stop_a_task_and_nothing_else_of_the_worker() {
        // The conversation view stops the task it shows. A yes to a question of the worker is the
        // overlay's real click alone, and the tasks are read with the conversations, not here.
        assert!(is_allowed_method("worker.cancel"));
        for method in [
            "worker.list",
            "worker.get",
            "worker.confirm",
            "worker.",
            "worker",
            "worker.cancelx",
            "Worker.cancel",
            " worker.cancel",
        ] {
            assert!(!is_allowed_method(method), "{method:?}");
        }
    }

    #[test]
    fn the_main_window_manages_telegram_but_only_by_the_named_methods() {
        for method in [
            "messaging.telegram.status",
            "messaging.telegram.connect",
            "messaging.telegram.set_enabled",
            "messaging.telegram.approve",
            "messaging.telegram.reject",
            "messaging.telegram.remove_user",
            "messaging.telegram.disconnect",
        ] {
            assert!(is_allowed_method(method), "{method}");
        }
        for method in [
            "messaging.telegram.",
            "messaging.telegram",
            "messaging.",
            "messaging.telegram.send",
            "messaging.telegram.statusx",
            "Messaging.telegram.status",
        ] {
            assert!(!is_allowed_method(method), "{method:?}");
        }
    }

    #[test]
    fn member_messaging_has_only_named_owner_window_methods() {
        for method in [
            "status",
            "connect",
            "disconnect",
            "set_enabled",
            "approve",
            "reject",
            "remove_user",
        ] {
            assert!(is_allowed_method(&format!("messaging.member.{method}")));
        }
        assert!(is_allowed_method("messaging.accounts"));
        for method in [
            "messaging.member",
            "messaging.member.send",
            "messaging.member.connectx",
            "messaging.accounts.delete",
        ] {
            assert!(!is_allowed_method(method));
        }
    }

    #[test]
    fn work_channels_and_checkpoints_have_only_named_main_window_methods() {
        for kind in ["slack", "discord"] {
            for action in [
                "status",
                "connect",
                "set_enabled",
                "approve",
                "reject",
                "remove_user",
                "disconnect",
            ] {
                assert!(is_allowed_method(&format!("messaging.{kind}.{action}")));
            }
            for action in ["send", "token", "approve_all", "statusx"] {
                assert!(!is_allowed_method(&format!("messaging.{kind}.{action}")));
            }
        }
        assert!(!is_allowed_method("computer.checkpoints"));
        assert!(!is_allowed_method("computer.fill_login"));
    }

    #[test]
    fn only_the_fixed_links_may_be_opened() {
        assert!(is_openable_link("https://t.me/BotFather"));
        assert!(is_openable_link("https://api.slack.com/apps"));
        assert!(is_openable_link(
            "https://discord.com/developers/applications"
        ));
        assert!(is_openable_link("https://github.com/login/device"));
        assert!(is_openable_link("https://github.com/settings/applications"));
        assert!(is_openable_link("ms-settings:privacy-microphone"));
        for pane in [
            "Privacy_Microphone",
            "Privacy_Accessibility",
            "Privacy_ListenEvent",
            "Privacy_ScreenCapture",
        ] {
            let url = format!("x-apple.systempreferences:com.apple.preference.security?{pane}");
            assert!(is_openable_link(&url), "{url}");
        }
        for url in [
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
            "x-apple.systempreferences:com.apple.preference.security",
            "x-apple.systempreferences:",
            "https://api.slack.com/apps/",
            "https://api.slack.com.evil.example/apps",
            "https://discord.com/developers/applications?redirect=evil",
            "https://github.com/login/device/",
            "https://github.com/login/device?user_code=ABCD",
            "http://github.com/login/device",
            "https://github.com/login/oauth/authorize",
            "https://github.com.evil.example/login/device",
            "ms-settings:privacy-camera",
            "ms-settings:privacy-microphone ",
            "ms-settings:",
            "MS-SETTINGS:privacy-microphone",
            "https://t.me/BotFather/",
            "http://t.me/BotFather",
            "https://t.me/other",
            "https://evil.example",
            "file:///C:/Windows/System32/calc.exe",
            "",
        ] {
            assert!(!is_openable_link(url), "{url:?}");
        }
    }

    #[test]
    fn chat_links_are_bounded_web_addresses_or_mail_drafts() {
        for url in [
            "https://www.cwa.gov.tw/V8/C/P/Typhoon/TY_WARN.html?lang=zh-TW&full=1",
            "http://example.com/a#part",
            "mailto:help@example.com?subject=Sample%20draft",
        ] {
            assert!(is_external_url(url), "{url}");
        }
        for url in [
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
            "ms-settings:privacy-microphone",
            "data:text/html,hello",
            "https://user:password@example.com/",
            "mailto:",
            "mailto://help@example.com",
            "mailto:help@example.com?subject=Sample%0d%0aHeader",
            "https://example.com/\n",
            "https://example.com/a b",
            "",
        ] {
            assert!(!is_external_url(url), "{url:?}");
        }
        assert!(!is_external_url(&format!(
            "https://example.com/{}",
            "a".repeat(8192)
        )));
        assert!(is_allowed_method("links.preview"));
        for method in ["links", "links.", "links.fetch", "Links.preview"] {
            assert!(!is_allowed_method(method));
        }
    }

    #[test]
    fn provider_docs_must_be_an_exact_https_address_from_the_core_registry() {
        let kinds = json!({"kinds": [
            {"kind": "vertex", "docs_url": "https://console.cloud.google.com/iam-admin/serviceaccounts"},
            {"kind": "custom", "docs_url": "file:///C:/Windows/System32/calc.exe"}
        ]});
        assert!(is_provider_docs_link(
            "https://console.cloud.google.com/iam-admin/serviceaccounts",
            &kinds
        ));
        for url in [
            "https://evil.example/",
            "https://console.cloud.google.com/iam-admin/serviceaccounts?extra=1",
            "http://console.cloud.google.com/iam-admin/serviceaccounts",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "",
        ] {
            assert!(!is_provider_docs_link(url, &kinds), "{url}");
        }
        for url in [
            "https://user:password@example.com/",
            "https://example.com/\n",
        ] {
            assert!(!is_provider_docs_link(
                url,
                &json!({"kinds": [{"docs_url": url}]})
            ));
        }
        assert!(!is_provider_docs_link("https://example.com/", &json!({})));
    }

    #[test]
    fn a_device_code_goes_to_the_window_and_a_bad_one_does_not() {
        let issued = |uri: &str| {
            notification(
                "integrations.device_code",
                json!({"catalog_id": "github", "name": "GitHub", "user_code": "WDJB-MJHT",
                       "verification_uri": uri, "expires_in": 900}),
            )
        };
        assert_eq!(
            main_event_from(&issued("https://github.com/login/device"), false),
            Some(MainEvent::DeviceCode {
                catalog_id: "github".to_owned(),
                name: "GitHub".to_owned(),
                user_code: "WDJB-MJHT".to_owned(),
                verification_uri: "https://github.com/login/device".to_owned(),
                expires_in: 900
            })
        );
        assert_eq!(
            main_event_from(&issued("http://github.com/login/device"), false),
            None
        );
        assert_eq!(
            main_event_from(
                &notification("integrations.device_code", json!({"catalog_id": "github"})),
                false
            ),
            None
        );
        assert_eq!(
            serde_json::to_string(&MainEvent::DeviceCode {
                catalog_id: "github".to_owned(),
                name: "GitHub".to_owned(),
                user_code: "ABCD-EFGH".to_owned(),
                verification_uri: "https://github.com/login/device".to_owned(),
                expires_in: 900
            })
            .unwrap(),
            r#"{"type":"DeviceCode","catalog_id":"github","name":"GitHub","user_code":"ABCD-EFGH","verification_uri":"https://github.com/login/device","expires_in":900}"#
        );
    }

    #[test]
    fn model_notices_only_forward_valid_sources_and_roles() {
        let filled = |source, roles| {
            main_event_from(
                &notification("models.filled", json!({ "source": source, "roles": roles })),
                false,
            )
        };
        assert_eq!(
            filled("Local", vec!["quick"]),
            Some(MainEvent::ModelsFilled {
                source: "Local".into(),
                roles: vec!["quick".into()]
            })
        );
        assert_eq!(filled("", vec!["quick"]), None);
        assert_eq!(filled("Local", vec![]), None);
        assert_eq!(filled("Local", vec!["agent"]), None);
        assert_eq!(filled("Local", vec!["stt", "stt"]), None);
        assert_eq!(filled("Local", vec!["stt"; 5]), None);
        assert_eq!(filled(&"界".repeat(201), vec!["answer"]), None);
        let missing = |role: &str| {
            main_event_from(
                &notification("models.missing", json!({"role": role})),
                false,
            )
        };
        assert_eq!(
            missing("cleanup"),
            Some(MainEvent::ModelMissing {
                role: "cleanup".into()
            })
        );
        assert_eq!(missing("other"), None);
    }

    #[test]
    fn a_lost_connection_goes_to_the_window_and_a_strange_one_does_not() {
        let lost =
            |id: &str, name: &str| notification("connectors.lost", json!({"id": id, "name": name}));
        assert_eq!(
            main_event_from(&lost("composio:gmail", "Gmail"), false),
            Some(MainEvent::ConnectionLost {
                id: "composio:gmail".to_owned(),
                name: "Gmail".to_owned()
            })
        );
        for (id, name) in [
            ("gmail", "Gmail"),
            ("composio:", "Gmail"),
            ("composio:Gmail", "Gmail"),
            ("composio:gm ail", "Gmail"),
            ("composio:gmail", ""),
        ] {
            assert_eq!(main_event_from(&lost(id, name), false), None, "{id} {name}");
        }
        assert_eq!(
            serde_json::to_string(&MainEvent::ConnectionLost {
                id: "composio:gmail".to_owned(),
                name: "Gmail".to_owned()
            })
            .unwrap(),
            r#"{"type":"ConnectionLost","id":"composio:gmail","name":"Gmail"}"#
        );
    }

    #[test]
    fn the_end_of_a_device_sign_in_goes_to_the_window() {
        let ended = notification("integrations.device_done", json!({"catalog_id": "github"}));
        assert_eq!(
            main_event_from(&ended, false),
            Some(MainEvent::DeviceDone {
                catalog_id: "github".to_owned()
            })
        );
        assert_eq!(
            main_event_from(&notification("integrations.device_done", json!({})), false),
            None
        );
        assert_eq!(
            serde_json::to_string(&MainEvent::DeviceDone {
                catalog_id: "github".to_owned()
            })
            .unwrap(),
            r#"{"type":"DeviceDone","catalog_id":"github"}"#
        );
    }

    #[test]
    fn the_window_stops_only_the_task_it_names() {
        assert_eq!(
            validate_core_call("worker.cancel", &json!({ "task_id": 7 })),
            Ok(())
        );
        for params in [
            json!({}),
            json!({ "task_id": null }),
            json!({ "task_id": "7" }),
            json!({ "task_id": -1 }),
            json!({ "task_id": 1.5 }),
        ] {
            assert!(
                validate_core_call("worker.cancel", &params).is_err(),
                "{params}"
            );
        }
    }

    #[test]
    fn the_window_runs_again_only_the_task_it_names() {
        assert!(is_allowed_method("worker.rerun"));
        assert_eq!(
            validate_core_call("worker.rerun", &json!({ "task_id": 7 })),
            Ok(())
        );
        for params in [
            json!({}),
            json!({ "task_id": null }),
            json!({ "task_id": "7" }),
            json!({ "task_id": -1 }),
            json!({ "task_id": 1.5 }),
        ] {
            assert!(
                validate_core_call("worker.rerun", &params).is_err(),
                "{params}"
            );
        }
    }

    #[test]
    fn the_whole_list_of_allowed_methods() {
        for method in [
            "owner_questions.answer",
            "owner_questions.bring",
            "connectors.catalog",
            "connectors.categories",
            "connectors.toolkit",
            "connectors.connect",
            "connectors.status",
            "connectors.disconnect",
            "connectors.tools",
            "connectors.set_tools",
            "connectors.set_key",
            "connectors.reveal_key",
            "connectors.google.configure",
            "connectors.google.connect",
            "history.list",
            "history.latest",
            "history.delete",
            "dictionary.list",
            "dictionary.add",
            "dictionary.import",
            "dictionary.delete",
            "settings.get",
            "settings.set",
            "folders.info",
            "folders.switch_branch",
            "folders.member",
            "secrets.status",
            "secrets.set_openrouter_key",
            "secrets.clear_openrouter_key",
            "status.get",
            "status.check_openrouter",
            "audio.devices",
            "audio.monitor",
            "models.status",
            "models.ensure",
            "models.local",
            "models.local_use",
            "models.local_cancel",
            "models.local_delete",
            "models.catalog",
            "stats.summary",
            "languages.list",
            "agent.history.list",
            "agent.history.clear",
            "agent.computer_choice",
            "agent.computer_suggestion",
            "integrations.catalog",
            "integrations.proposal",
            "integrations.connect",
            "integrations.connect_cancel",
            "integrations.add",
            "integrations.set_enabled",
            "integrations.disconnect",
            "integrations.refresh",
            "integrations.set_tool_enabled",
            "integrations.set_tools_enabled",
            "integrations.approve_tool",
            "integrations.audit",
            "integrations.inventory",
            "toolsets.list",
            "worker.cancel",
            "worker.rerun",
            "memory.get",
            "memory.update",
            "memory.clear",
            "memory.summary_clear",
            "services.status",
            "services.set_key",
            "services.clear_key",
            "speech.say",
            "speech.voices",
            "speech.models",
            "speech.test",
            "members.list",
            "members.create",
            "members.update",
            "members.delete",
            "members.set_avatar",
            "members.set_cover",
            "members.avatar_generate",
            "members.library",
            "members.library_file",
            "members.read",
            "members.viewing",
            "members.tool_choices",
            "groups.create",
            "groups.update",
            "groups.delete",
            "routines.list",
            "routines.webhook",
            "routines.create",
            "routines.update",
            "routines.delete",
            "routines.template",
            "safety.rules.list",
            "safety.rules.create",
            "safety.rules.update",
            "safety.rules.delete",
            "background.questions.list",
            "background.answer",
        ] {
            assert!(is_allowed_method(method), "{method}");
        }
        for method in [
            "",
            "connectors.",
            "connectors.execute",
            "connectors.google.revoke",
            "xconnectors.status",
            "safety.",
            "safety.rules.",
            "background.",
            "background.cancel",
            "history",
            "history.",
            "dictation.start",
            "dictation.stop",
            "dictation.cancel",
            // the tidy key's own call: only the controller makes it, with what it copied itself
            "dictation.tidy",
            "agent.ask",
            "agent.confirm",
            "agent.cancel",
            "brain.finalize_dictation",
            "integrations", // the prefix alone is no method
            "integrations.",
            "Integrations.catalog",
            "xintegrations.catalog",
            "toolsets", // the prefix alone is no method
            "toolsets.",
            "Toolsets.list",
            "xtoolsets.list",
            "audio.set_device", // goes through device_settings_set
            "audio.start",
            "speech.",
            "pricing.get", // gone: models.catalog has every price
            "core.hello",
            "xhistory.list",
            " history.list",
            "HISTORY.list",
        ] {
            assert!(!is_allowed_method(method), "{method:?}");
        }
    }

    #[test]
    fn the_settings_page_reads_the_catalog_of_models_but_no_other_models_method() {
        assert!(is_allowed_method("models.catalog"));
        // `models.` names the speech models of this computer too: each method is let through by
        // its name, never by the prefix.
        for method in [
            "models.",
            "models",
            "models.catalogue",
            "models.catalog.refresh",
            "models.download",
            "models.progress",
            "Models.catalog",
            " models.catalog",
            "xmodels.catalog",
        ] {
            assert!(!is_allowed_method(method), "{method:?}");
        }
    }

    // ---- values the core does not check ----

    fn set(key: &str, value: Value) -> Result<(), String> {
        validate_core_call("settings.set", &json!({"key": key, "value": value}))
    }

    #[test]
    fn the_languages_go_to_the_core_which_checks_them() {
        assert!(set("languages", json!(["zh-TW"])).is_ok());
        assert!(set("languages", json!(["zh-HK", "en-US", "ja-JP"])).is_ok());
        assert!(!is_allowed_method("languages.set"));
    }

    #[test]
    fn the_monthly_limit_is_a_number_of_0_or_more_or_null_for_none() {
        assert!(set("monthly_limit_usd", json!(0)).is_ok());
        assert!(set("monthly_limit_usd", json!(10)).is_ok());
        assert!(set("monthly_limit_usd", json!(7.5)).is_ok());
        // 不設上限 in Settings › 用量 stores null: no limit at all.
        assert!(set("monthly_limit_usd", json!(null)).is_ok());
        assert!(set("monthly_limit_usd", json!(-1)).is_err());
        assert!(set("monthly_limit_usd", json!(-0.01)).is_err());
        assert!(set("monthly_limit_usd", json!("10")).is_err());
        assert!(set("monthly_limit_usd", json!(true)).is_err());
    }

    #[test]
    fn the_cost_of_one_background_task_is_one_of_four_amounts() {
        for cap in [0.1, 0.2, 0.5, 1.0] {
            assert!(set("worker_cost_cap_usd", json!(cap)).is_ok(), "{cap}");
        }
        assert!(set("worker_cost_cap_usd", json!(1)).is_ok());
        for cap in [
            json!(0),
            json!(0.3),
            json!(2),
            json!(-1),
            json!("0.5"),
            json!(null),
        ] {
            assert!(set("worker_cost_cap_usd", cap.clone()).is_err(), "{cap}");
        }
    }

    #[test]
    fn the_history_retention_is_at_least_a_day() {
        assert!(set("history_retention_days", json!(1)).is_ok());
        assert!(set("history_retention_days", json!(30)).is_ok());
        assert!(set("history_retention_days", json!(36500)).is_ok());
        assert!(set("history_retention_days", json!(0)).is_err());
        assert!(set("history_retention_days", json!(-1)).is_err());
        assert!(set("history_retention_days", json!(7.5)).is_err());
        assert!(set("history_retention_days", json!("30")).is_err());
    }

    #[test]
    fn the_model_is_checked_too() {
        assert!(set("cleanup_model", json!("google/gemini-3.1-flash-lite")).is_ok());
        assert!(set("cleanup_model", json!("")).is_err());
        assert!(set("cleanup_model", json!(3)).is_err());
    }

    #[test]
    fn the_local_model_may_be_none_and_the_core_checks_the_rest() {
        // None is "no local model": the core refuses it only while the engine is local.
        assert!(set("stt_local_model", json!(null)).is_ok());
        assert!(set("stt_local_model", json!("sensevoice")).is_ok());
    }

    #[test]
    fn the_speech_to_text_engine_is_cloud_or_local() {
        assert!(set("stt_engine", json!("cloud")).is_ok());
        assert!(set("stt_engine", json!("local")).is_ok());
        assert_eq!(
            set("stt_engine", json!("gpu")),
            Err("語音轉文字只能選雲端或本機".to_owned())
        );
        assert!(set("stt_engine", json!(null)).is_err());
        // the core checks each model against OpenRouter's list
        assert!(set("stt_cloud_model", json!("openai/gpt-transcribe")).is_ok());
        assert!(set("stt_cloud_model", json!("deepgram/nova-3")).is_ok());
    }

    #[test]
    fn the_search_of_the_conversation_takes_words_and_a_whole_limit() {
        let search = |params: Value| validate_core_call("agent.history.search", &params);
        assert!(search(json!({"query": "出差", "limit": 100})).is_ok());
        assert!(search(json!({"query": "出差"})).is_ok());
        assert!(search(json!({"query": "x".repeat(200)})).is_ok());
        for params in [
            json!({}),
            json!({"query": ""}),
            json!({"query": "   "}),
            json!({"query": 5}),
            json!({"query": "x".repeat(201)}),
            json!({"query": "出差", "limit": "5"}),
            json!({"query": "出差", "limit": 2.5}),
            json!({"query": "出差", "limit": -1}),
        ] {
            assert!(search(params.clone()).is_err(), "{params}");
        }
    }

    #[test]
    fn other_calls_pass_through_to_the_core() {
        assert!(validate_core_call("history.list", &json!({"limit": 50})).is_ok());
        assert!(validate_core_call("settings.get", &json!({})).is_ok());
        // an unknown setting is the core's to refuse
        assert!(set("something_else", json!(1)).is_ok());
        // a settings.set without a key or value is the core's to refuse too
        assert!(validate_core_call("settings.set", &json!({})).is_ok());
    }

    // ---- what the window hears from the core ----

    fn notification(method: &str, params: Value) -> Notification {
        Notification {
            method: method.to_owned(),
            params,
        }
    }

    #[test]
    fn levels_are_forwarded_only_while_monitoring() {
        let level = notification("audio.level", json!({"session_id": null, "level": 0.25}));
        assert_eq!(
            main_event_from(&level, true),
            Some(MainEvent::Level { value: 0.25 })
        );
        assert_eq!(main_event_from(&level, false), None);
    }

    #[test]
    fn the_loudness_of_a_dictation_is_not_the_microphone_meter() {
        let during_dictation =
            notification("audio.level", json!({"session_id": "abc", "level": 0.5}));
        assert_eq!(main_event_from(&during_dictation, true), None);
        // a core that leaves the session out is talking about the monitor
        let plain = notification("audio.level", json!({"level": 0.5}));
        assert_eq!(
            main_event_from(&plain, true),
            Some(MainEvent::Level { value: 0.5 })
        );
    }

    #[test]
    fn levels_are_kept_between_0_and_1() {
        let level = |v: Value| notification("audio.level", json!({"session_id": null, "level": v}));
        assert_eq!(
            main_event_from(&level(json!(3.0)), true),
            Some(MainEvent::Level { value: 1.0 })
        );
        assert_eq!(
            main_event_from(&level(json!(-1.0)), true),
            Some(MainEvent::Level { value: 0.0 })
        );
        assert_eq!(main_event_from(&level(json!("loud")), true), None);
        assert_eq!(main_event_from(&level(json!(null)), true), None);
    }

    #[test]
    fn an_imports_steps_reach_the_window_by_its_id() {
        let step = notification(
            "skills.import_progress",
            json!({"import_id": "a1", "step": "read", "done": 3, "total": 7}),
        );
        assert_eq!(
            serde_json::to_value(main_event_from(&step, false).unwrap()).unwrap(),
            json!({"type": "SkillImportProgress", "import_id": "a1", "step": "read", "done": 3, "total": 7})
        );
        let fetch = notification(
            "skills.import_progress",
            json!({"import_id": "a1", "step": "fetch"}),
        );
        assert_eq!(
            serde_json::to_value(main_event_from(&fetch, false).unwrap()).unwrap(),
            json!({"type": "SkillImportProgress", "import_id": "a1", "step": "fetch", "done": null, "total": null})
        );
        let odd = notification(
            "skills.import_progress",
            json!({"import_id": "a1", "step": "launch"}),
        );
        assert_eq!(main_event_from(&odd, false), None);
    }

    #[test]
    fn model_progress_is_always_forwarded() {
        let progress = notification(
            "models.progress",
            json!({"name": "qwen3-asr", "done": 380_000_000u64, "total": 900_000_000u64}),
        );
        let expected = Some(MainEvent::ModelProgress {
            name: "qwen3-asr".to_owned(),
            done: 380_000_000,
            total: 900_000_000,
        });
        assert_eq!(main_event_from(&progress, false), expected);
        assert_eq!(main_event_from(&progress, true), expected);
        let broken = notification("models.progress", json!({"name": "qwen3-asr"}));
        assert_eq!(main_event_from(&broken, true), None);
    }

    #[test]
    fn member_activity_forwards_only_valid_states_and_member_ids() {
        for state in [
            "thinking",
            "working",
            "searching",
            "computer",
            "waiting",
            "blocked",
            "done",
            "error",
            "idle",
        ] {
            for member_id in [0, 7] {
                let event = main_event_from(
                    &notification(
                        "member.activity",
                        json!({"member_id": member_id, "state": state, "label": "Sample public action"}),
                    ),
                    false,
                );
                assert_eq!(
                    event,
                    Some(MainEvent::MemberActivity {
                        member_id,
                        state: state.to_owned(),
                        label: "Sample public action".to_owned()
                    })
                );
                assert_eq!(
                    serde_json::to_value(event.unwrap()).unwrap(),
                    json!({"type": "MemberActivity", "member_id": member_id, "state": state, "label": "Sample public action"})
                );
            }
        }
        for payload in [
            json!({}),
            json!({"member_id": 1}),
            json!({"state": "idle"}),
            json!({"member_id": -1, "state": "idle"}),
            json!({"member_id": "1", "state": "idle"}),
            json!({"member_id": true, "state": "idle"}),
            json!({"member_id": 1.5, "state": "idle"}),
            json!({"member_id": 1, "state": null}),
            json!({"member_id": 1, "state": "unknown"}),
        ] {
            assert_eq!(
                main_event_from(&notification("member.activity", payload), true),
                None
            );
        }
    }

    #[test]
    fn a_turn_and_a_task_that_moved_on_are_forwarded_by_their_ids() {
        let turn = notification("agent.turn", json!({"turn_id": 12}));
        assert_eq!(
            main_event_from(&turn, false),
            Some(MainEvent::AgentTurn {
                turn_id: 12,
                member_id: 0
            })
        );
        let theirs = notification("agent.turn", json!({"turn_id": 13, "member_id": 4}));
        assert_eq!(
            main_event_from(&theirs, false),
            Some(MainEvent::AgentTurn {
                turn_id: 13,
                member_id: 4
            })
        );
        let task = notification(
            "worker.changed",
            json!({"task_id": 3, "state": "running", "running": true, "model_calls": 2,
                   "tool_calls": 1, "cost_usd": 0.004}),
        );
        assert_eq!(
            main_event_from(&task, false),
            Some(MainEvent::WorkerChanged {
                task_id: 3,
                state: "running".to_owned(),
                running: true
            })
        );
        for broken in [
            notification("agent.turn", json!({})),
            notification("agent.turn", json!({"turn_id": "12"})),
            notification("worker.changed", json!({"task_id": 3, "state": "done"})),
            notification(
                "worker.changed",
                json!({"task_id": -3, "state": "done", "running": false}),
            ),
        ] {
            assert_eq!(main_event_from(&broken, true), None, "{:?}", broken.params);
        }
        // The report says what Raphael said: it is the overlay's, and the page reads the turn.
        let report = notification(
            "worker.report",
            json!({"task_id": 3, "state": "done", "prefix": "告", "text": "x"}),
        );
        assert_eq!(main_event_from(&report, true), None);
    }

    #[test]
    fn a_generated_picture_failure_tells_the_window_its_kind_and_fix_and_nothing_else() {
        let err = crate::rpc::RpcError {
            code: 1001,
            message: "Avatar generation failed".into(),
            data: Some(
                json!({"kind": "image_model_missing", "reason": "secret words",
                "missing": {"resource": "image", "requirement": "image_generation", "repair": "models"},
                "target": {"pane": "models", "field": "image-model"}}),
            ),
        };
        let text = window_error("members.avatar_generate", &err);
        assert_eq!(
            text,
            r#"[1001] Avatar generation failed {"kind":"image_model_missing","repair":"models","resource":"image"}"#
        );
        assert!(!text.contains("secret"));
        assert_eq!(
            window_error("members.update", &err),
            "[1001] Avatar generation failed"
        );
        let odd = crate::rpc::RpcError {
            data: Some(json!({"kind": "<b>x</b>"})),
            ..err
        };
        assert_eq!(
            window_error("members.avatar_generate", &odd),
            "[1001] Avatar generation failed"
        );
    }

    #[test]
    fn data_changes_are_forwarded_without_private_fields() {
        for (method, params, expected) in [
            (
                "routines.changed",
                json!({"member_id": 4, "prompt": "private"}),
                json!({"type": "RoutinesChanged", "member_id": 4}),
            ),
            (
                "calendar.changed",
                json!({"title": "private"}),
                json!({"type": "CalendarChanged"}),
            ),
            (
                "members.changed",
                json!({"name": "private"}),
                json!({"type": "MembersChanged"}),
            ),
            (
                "memory.changed",
                json!({"member_id": 4, "space": "own", "body": "private"}),
                json!({"type": "MemoryChanged", "member_id": 4, "space": "own"}),
            ),
            (
                "memory.changed",
                json!({"member_id": 0, "space": "shared"}),
                json!({"type": "MemoryChanged", "member_id": 0, "space": "shared"}),
            ),
            (
                "memory.changed",
                json!({"member_id": 4}),
                json!({"type": "MemoryChanged", "member_id": 4}),
            ),
        ] {
            for monitoring in [false, true] {
                let event = main_event_from(&notification(method, params.clone()), monitoring);
                assert_eq!(serde_json::to_value(event).unwrap(), expected);
            }
        }
        for (method, params) in [
            ("routines.changed", json!({})),
            ("routines.changed", json!({"member_id": -1})),
            ("memory.changed", json!({"member_id": "4"})),
            (
                "memory.changed",
                json!({"member_id": 4, "space": "invalid"}),
            ),
        ] {
            assert_eq!(main_event_from(&notification(method, params), false), None);
        }
    }

    #[test]
    fn a_quota_warning_carries_only_its_window_and_numbers() {
        let warning = notification(
            "quota.warning",
            json!({"provider": "codex", "period": "fiveHour", "remaining_percent": 8,
                   "resets_at": 1_792_818_900_u64, "detail": "private"}),
        );
        for monitoring in [false, true] {
            assert_eq!(
                serde_json::to_value(main_event_from(&warning, monitoring)).unwrap(),
                json!({"type": "QuotaWarning", "provider": "codex", "period": "fiveHour",
                       "remaining_percent": 8.0, "resets_at": 1_792_818_900_u64})
            );
        }
        let unknown_reset = notification(
            "quota.warning",
            json!({"provider": "claude", "period": "weeklyOpus", "remaining_percent": 7.5, "resets_at": null}),
        );
        assert_eq!(
            serde_json::to_value(main_event_from(&unknown_reset, false)).unwrap(),
            json!({"type": "QuotaWarning", "provider": "claude", "period": "weeklyOpus", "remaining_percent": 7.5})
        );
        for broken in [
            json!({"provider": "openrouter", "period": "fiveHour", "remaining_percent": 8}),
            json!({"provider": "codex", "period": "daily", "remaining_percent": 8}),
            json!({"provider": "codex", "period": "fiveHour", "remaining_percent": 120}),
            json!({"provider": "codex", "period": "fiveHour", "remaining_percent": "8"}),
            json!({"provider": "codex", "period": "fiveHour"}),
        ] {
            assert_eq!(
                main_event_from(&notification("quota.warning", broken.clone()), false),
                None,
                "{broken}"
            );
        }
    }

    #[test]
    fn other_notifications_are_not_forwarded() {
        assert_eq!(
            main_event_from(&notification("dictation.partial", json!({})), true),
            None
        );
    }

    #[test]
    fn a_restarted_core_reaches_existing_readiness_consumers() {
        assert_eq!(
            main_event_from(&notification(CORE_READY, json!({})), false),
            Some(MainEvent::CoreReady)
        );
        assert_eq!(
            main_event_from(&notification("core.restarted", json!({})), false),
            Some(MainEvent::CoreReady)
        );
        assert_eq!(
            serde_json::to_string(&MainEvent::CoreReady).unwrap(),
            r#"{"type":"CoreReady"}"#
        );
    }

    #[test]
    fn a_core_that_cannot_start_reaches_the_existing_startup_notice() {
        assert_eq!(
            serde_json::to_value(main_event_from(
                &notification("core.down", json!({})),
                false
            ))
            .unwrap(),
            json!({"type": "SetupMissing", "missing": {
                "requirement": "startup", "resource": "app", "state": "broken", "repair": null,
            }})
        );
    }

    #[test]
    fn events_have_the_shape_the_page_expects() {
        assert_eq!(
            serde_json::to_string(&MainEvent::Level { value: 0.5 }).unwrap(),
            r#"{"type":"Level","value":0.5}"#
        );
        assert_eq!(
            serde_json::to_string(&MainEvent::ModelProgress {
                name: "silero-vad".to_owned(),
                done: 1,
                total: 2
            })
            .unwrap(),
            r#"{"type":"ModelProgress","name":"silero-vad","done":1,"total":2}"#
        );
        assert_eq!(
            serde_json::to_string(&MainEvent::LearnLimited {
                app: "vscode".to_owned(),
                reason: "accessibility_off".to_owned()
            })
            .unwrap(),
            r#"{"type":"LearnLimited","app":"vscode","reason":"accessibility_off"}"#
        );
        assert_eq!(
            serde_json::to_string(&MainEvent::AgentTurn {
                turn_id: 4,
                member_id: 2
            })
            .unwrap(),
            r#"{"type":"AgentTurn","turn_id":4,"member_id":2}"#
        );
        assert_eq!(
            serde_json::to_string(&MainEvent::WorkerChanged {
                task_id: 2,
                state: "done".to_owned(),
                running: false
            })
            .unwrap(),
            r#"{"type":"WorkerChanged","task_id":2,"state":"done","running":false}"#
        );
        assert_eq!(
            serde_json::to_string(&MainEvent::TrayOpen {
                page: TrayPage::Dictionary,
                action: Some(TrayAction::AddWord)
            })
            .unwrap(),
            r#"{"type":"TrayOpen","page":"dictionary","action":"add-word"}"#
        );
        assert_eq!(
            serde_json::to_string(&MainEvent::TrayOpen {
                page: TrayPage::History,
                action: None
            })
            .unwrap(),
            r#"{"type":"TrayOpen","page":"history"}"#
        );
        // A template file that was opened carries no text or path: the window asks for it.
        assert_eq!(
            serde_json::to_string(&MainEvent::TemplateFile).unwrap(),
            r#"{"type":"TemplateFile"}"#
        );
    }

    #[test]
    fn the_keys_and_the_phases_of_a_dictation_have_the_shape_the_guide_expects() {
        assert_eq!(
            serde_json::to_string(&MainEvent::Hotkey {
                kind: HotkeyKind::AgentDown
            })
            .unwrap(),
            r#"{"type":"Hotkey","kind":"agent_down"}"#
        );
        for (phase, name) in [
            (DictationPhase::Listening, "listening"),
            (DictationPhase::Processing, "processing"),
            (DictationPhase::Pasted, "pasted"),
            (DictationPhase::Cancelled, "cancelled"),
            (DictationPhase::Failed, "failed"),
        ] {
            assert_eq!(
                serde_json::to_string(&MainEvent::Dictation {
                    phase,
                    agent: false,
                    member_id: None,
                })
                .unwrap(),
                format!(r#"{{"type":"Dictation","phase":"{name}","agent":false}}"#)
            );
        }
        assert_eq!(
            serde_json::to_string(&MainEvent::Dictation {
                phase: DictationPhase::Listening,
                agent: true,
                member_id: None,
            })
            .unwrap(),
            r#"{"type":"Dictation","phase":"listening","agent":true}"#
        );
        assert_eq!(
            serde_json::to_value(MainEvent::Dictation {
                phase: DictationPhase::Listening,
                agent: true,
                member_id: Some(3),
            })
            .unwrap(),
            json!({"type": "Dictation", "phase": "listening", "agent": true, "member_id": 3})
        );
    }

    #[test]
    fn every_hotkey_event_has_a_kind() {
        for (event, kind) in [
            (HotkeyEvent::DictationDown, HotkeyKind::DictationDown),
            (HotkeyEvent::DictationUp, HotkeyKind::DictationUp),
            (HotkeyEvent::AgentDown, HotkeyKind::AgentDown),
            (HotkeyEvent::AgentUp, HotkeyKind::AgentUp),
            (HotkeyEvent::PasteLast, HotkeyKind::PasteLast),
            (HotkeyEvent::Tidy, HotkeyKind::Tidy),
            (HotkeyEvent::Cancel, HotkeyKind::Cancel),
        ] {
            assert_eq!(HotkeyKind::from(event), kind);
        }
    }

    #[test]
    fn practising_reports_the_keys_but_starts_nothing_except_cancel() {
        for event in [
            HotkeyEvent::DictationDown,
            HotkeyEvent::DictationUp,
            HotkeyEvent::AgentDown,
            HotkeyEvent::AgentUp,
            HotkeyEvent::PasteLast,
            HotkeyEvent::Tidy,
        ] {
            assert!(acts_on(event, false), "{event:?} acts when not practising");
            assert!(
                !acts_on(event, true),
                "{event:?} is only reported while practising"
            );
        }
        assert!(acts_on(HotkeyEvent::Cancel, true));
        assert!(acts_on(HotkeyEvent::Cancel, false));
    }

    #[test]
    fn the_practice_flag_is_off_until_a_lesson_turns_it_on() {
        // The only test that touches the flag, so that parallel tests cannot see it change.
        assert!(!practising());
        PRACTICE.store(true, Ordering::SeqCst);
        assert!(practising());
        PRACTICE.store(false, Ordering::SeqCst);
        assert!(!practising());
    }

    // ---- events of the app itself ----

    fn limited(app: &str) -> MainEvent {
        MainEvent::LearnLimited {
            app: app.to_owned(),
            reason: "accessibility_off".to_owned(),
        }
    }

    /// A page that records the JSON of what it is sent, or refuses everything.
    fn page_channel(refuses: bool) -> (Channel<MainEvent>, Arc<Mutex<Vec<String>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let channel = Channel::new(move |body| {
            if refuses {
                return Err(tauri::Error::Io(std::io::Error::other("the page is gone")));
            }
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                sink.lock().unwrap().push(json);
            }
            Ok(())
        });
        (channel, seen)
    }

    #[test]
    fn an_event_waits_for_the_page_and_reaches_it_when_it_subscribes() {
        let mut page = Page::new();
        page.deliver(limited("vscode"));
        let (channel, seen) = page_channel(false);
        assert!(seen.lock().unwrap().is_empty());
        page.subscribe(channel);
        assert_eq!(
            *seen.lock().unwrap(),
            [r#"{"type":"LearnLimited","app":"vscode","reason":"accessibility_off"}"#]
        );
        // It is not delivered twice.
        let (second, seen_again) = page_channel(false);
        page.subscribe(second);
        assert!(seen_again.lock().unwrap().is_empty());
    }

    #[test]
    fn dictated_text_reaches_only_the_current_page_and_is_never_replayed() {
        let mut page = Page::new();
        page.deliver(MainEvent::DictationPasted {
            text: "disposable dictation".into(),
        });
        assert!(page.waiting.is_empty());
        let (channel, seen) = page_channel(false);
        page.subscribe(channel);
        assert!(seen.lock().unwrap().is_empty());
        page.deliver(MainEvent::DictationPasted {
            text: "disposable dictation".into(),
        });
        assert_eq!(seen.lock().unwrap().len(), 1);
        let (gone, _) = page_channel(true);
        page.subscribe(gone);
        page.deliver(MainEvent::DictationPasted {
            text: "discard this text".into(),
        });
        let (next, seen) = page_channel(false);
        page.subscribe(next);
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn an_event_goes_straight_to_a_page_that_is_listening() {
        let mut page = Page::new();
        let (channel, seen) = page_channel(false);
        page.subscribe(channel);
        page.deliver(limited("cursor"));
        assert_eq!(seen.lock().unwrap().len(), 1);
        assert!(page.waiting.is_empty());
    }

    #[test]
    fn a_page_that_went_away_leaves_the_event_for_the_next_one() {
        let mut page = Page::new();
        let (gone, _) = page_channel(true);
        page.subscribe(gone);
        page.deliver(limited("vscode"));
        assert!(page.channel.is_none());
        let (next, seen) = page_channel(false);
        page.subscribe(next);
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[test]
    fn only_a_few_events_wait_for_a_page() {
        let mut page = Page::new();
        for n in 0..WAITING_MAX + 5 {
            page.deliver(limited(&format!("editor{n}")));
        }
        assert_eq!(page.waiting.len(), WAITING_MAX);
    }

    // ---- after the core (re)starts ----

    /// A core that records its calls; `audio.monitor` fails if `monitor_fails`, and turns
    /// `page_turns_off` false while it runs (the page switching the meter off meanwhile).
    #[derive(Default)]
    struct RecordingCore {
        calls: Mutex<Vec<(String, Value)>>,
        monitor_fails: bool,
        page_turns_off: Option<Arc<AtomicBool>>,
    }

    impl RecordingCore {
        fn calls(&self) -> Vec<(String, Value)> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl CoreApi for RecordingCore {
        async fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
            self.calls.lock().unwrap().push((method.to_owned(), params));
            if method == "audio.monitor" {
                if let Some(flag) = &self.page_turns_off {
                    flag.store(false, Ordering::Relaxed);
                }
                if self.monitor_fails {
                    return Err(RpcError::new(-32603, "no"));
                }
            }
            Ok(json!({}))
        }
    }

    fn call(method: &str, params: Value) -> (String, Value) {
        (method.to_owned(), params)
    }

    #[tokio::test]
    async fn a_new_core_gets_the_microphone_and_the_meter_back() {
        let core = RecordingCore::default();
        let monitoring = AtomicBool::new(true);
        restore_core(&core, Some("USB Mic"), &monitoring).await;
        assert_eq!(
            core.calls(),
            vec![
                call("audio.set_device", json!({"name": "USB Mic"})),
                call("audio.monitor", json!({"on": true})),
            ]
        );
        assert!(monitoring.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn a_new_core_is_not_asked_to_monitor_when_the_page_was_not() {
        let core = RecordingCore::default();
        let monitoring = AtomicBool::new(false);
        restore_core(&core, None, &monitoring).await;
        assert!(
            core.calls().is_empty(),
            "the default microphone needs no call"
        );
        assert!(!monitoring.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn a_failed_monitor_is_not_counted_as_monitoring() {
        let core = RecordingCore {
            monitor_fails: true,
            ..RecordingCore::default()
        };
        let monitoring = AtomicBool::new(true);
        restore_core(&core, None, &monitoring).await;
        assert_eq!(
            core.calls(),
            vec![call("audio.monitor", json!({"on": true}))]
        );
        assert!(!monitoring.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn the_meter_switched_off_meanwhile_is_switched_off_again() {
        let monitoring = Arc::new(AtomicBool::new(true));
        let core = RecordingCore {
            page_turns_off: Some(monitoring.clone()),
            ..RecordingCore::default()
        };
        restore_core(&core, None, &monitoring).await;
        assert_eq!(
            core.calls(),
            vec![
                call("audio.monitor", json!({"on": true})),
                call("audio.monitor", json!({"on": false})),
            ]
        );
        assert!(!monitoring.load(Ordering::Relaxed));
    }

    // ---- changing the device settings ----

    /// Records what is done, and fails at the step named in `fail`.
    #[derive(Default)]
    struct Fake {
        log: Mutex<Vec<String>>,
        fail: Option<&'static str>,
        /// The bindings of the last `bindings` step.
        bound: Mutex<Option<Bindings>>,
    }

    impl Fake {
        fn failing(step: &'static str) -> Self {
            Self {
                fail: Some(step),
                ..Self::default()
            }
        }

        fn done(&self) -> Vec<String> {
            self.log.lock().unwrap().clone()
        }

        fn record(&self, step: &str, what: String) -> Result<(), String> {
            self.log.lock().unwrap().push(format!("{step} {what}"));
            if self.fail == Some(step) {
                return Err(format!("{step} failed"));
            }
            Ok(())
        }
    }

    impl Effects for Fake {
        async fn bindings(&self, bindings: &Bindings) -> Result<(), String> {
            *self.bound.lock().unwrap() = Some(bindings.clone());
            self.record("bindings", bindings.dictation.join(","))
        }

        async fn microphone(&self, name: Option<&str>) -> Result<(), String> {
            self.record("microphone", name.unwrap_or("default").to_owned())
        }

        fn autostart(&self, on: bool) -> Result<(), String> {
            self.record("autostart", on.to_string())
        }

        fn overlay(&self, emblem_px: u32, subtitles: Subtitles, language: &str) {
            let _ = self.record(
                "overlay",
                format!("{emblem_px} {} {language}", subtitles.as_str()),
            );
        }

        fn theme(&self, appearance: Appearance) {
            let _ = self.record("theme", format!("{appearance:?}"));
        }

        fn dictation_mode(&self, mode: DictationMode) {
            let _ = self.record("dictation_mode", mode.as_str().to_owned());
        }

        fn ui_language(&self, language: &str) {
            let _ = self.record("ui_language", language.to_owned());
        }

        fn auto_learn(&self, on: bool) {
            let _ = self.record("auto_learn", on.to_string());
        }

        fn tray_menu(&self) {
            self.log.lock().unwrap().push("tray_menu".to_owned());
        }
    }

    // ---- the core's answer to audio.set_device ----

    #[test]
    fn a_microphone_the_core_accepted_is_a_success() {
        assert_eq!(microphone_outcome(Ok(json!({}))), Ok(()));
    }

    #[test]
    fn a_core_that_is_down_is_told_again_when_it_is_back() {
        let reply = Err(RpcError::new(CORE_EXITED, "the core is not running"));
        assert_eq!(microphone_outcome(reply), Ok(()));
    }

    #[test]
    fn a_core_that_does_not_answer_is_a_failure() {
        let reply = Err(RpcError::new(TIMEOUT, "no answer within 5 s"));
        let err = microphone_outcome(reply).unwrap_err();
        assert!(err.contains("麥克風"), "{err}");
    }

    #[test]
    fn a_core_that_refuses_the_microphone_is_a_failure() {
        let reply = Err(RpcError::new(1004, "no such device"));
        let err = microphone_outcome(reply).unwrap_err();
        assert!(err.contains("no such device"), "{err}");
    }

    // ---- blocking work ----

    #[tokio::test(flavor = "current_thread")]
    async fn blocking_work_does_not_hold_up_the_runtime() {
        use std::time::{Duration, Instant};
        // A task on this one-thread runtime. It can only run while this test awaits.
        let ran = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&ran);
        let task = tokio::spawn(async move { flag.store(true, Ordering::SeqCst) });
        let seen = Arc::clone(&ran);
        let result = run_blocking(move || {
            let deadline = Instant::now() + Duration::from_secs(2);
            while !seen.load(Ordering::SeqCst) {
                if Instant::now() > deadline {
                    return Err("the runtime was held up".to_owned());
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            Ok(7)
        })
        .await;
        task.await.unwrap();
        assert_eq!(result, Ok(7));
    }

    #[tokio::test]
    async fn blocking_work_passes_its_error_on() {
        let result: Result<(), String> = run_blocking(|| Err("nope".to_owned())).await;
        assert_eq!(result, Err("nope".to_owned()));
    }

    fn changed(patch: Value) -> (DeviceSettings, DeviceSettings) {
        let old = DeviceSettings::default();
        let mut new = old.clone();
        new.apply_patch(&patch).unwrap();
        (old, new)
    }

    #[tokio::test]
    async fn unchanged_settings_touch_nothing() {
        let fake = Fake::default();
        let same = DeviceSettings::default();
        apply_changes(&fake, &same, &same).await.unwrap();
        assert_eq!(fake.done(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn only_what_changed_is_applied() {
        let fake = Fake::default();
        let (old, new) = changed(json!({"emblem_size": 194}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["overlay 194 on zh-TW"]);

        let fake = Fake::default();
        let (old, new) = changed(json!({"appearance": "dark", "autostart": false}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["autostart false", "theme Dark"]);

        let fake = Fake::default();
        let (old, new) = changed(json!({"microphone": "耳機麥克風", "subtitles": "off"}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(
            fake.done(),
            [
                "microphone 耳機麥克風",
                "overlay 150 off zh-TW",
                "tray_menu"
            ]
        );

        // the answer to "onboarded" is the settings file's alone
        let fake = Fake::default();
        let (old, new) = changed(json!({"onboarded": true}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn the_bindings_are_made_of_all_four_actions() {
        let fake = Fake::default();
        let (old, new) = changed(json!({"agent_keys": ["F8"]}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["bindings AltRight"]);
        assert_eq!(
            fake.bound.lock().unwrap().clone().unwrap(),
            Bindings {
                dictation: vec!["AltRight".to_owned()],
                paste_last: vec!["AltRight+V".to_owned()],
                agent: vec!["F8".to_owned()],
                tidy: vec!["AltRight+T".to_owned()],
            }
        );
        assert_eq!(bindings_of(&DeviceSettings::default()), Bindings::default());

        // a refused agent key changes nothing else
        let fake = Fake::failing("bindings");
        let (old, new) = changed(json!({"agent_keys": ["F8"], "emblem_size": 194}));
        assert!(apply_changes(&fake, &old, &new).await.is_err());
        assert_eq!(fake.done(), ["bindings AltRight"]);
    }

    #[tokio::test]
    async fn a_changed_tidy_key_is_handed_to_the_hotkeys_with_the_others() {
        let fake = Fake::default();
        let (old, new) = changed(json!({"tidy_keys": ["F8"]}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["bindings AltRight"]);
        assert_eq!(fake.bound.lock().unwrap().clone().unwrap().tidy, ["F8"]);
        // no key is handed over as no key
        let fake = Fake::default();
        let (old, new) = changed(json!({"tidy_keys": []}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert!(fake.bound.lock().unwrap().clone().unwrap().tidy.is_empty());
    }

    #[tokio::test]
    async fn turning_learning_on_or_off_is_handed_to_the_learner() {
        let fake = Fake::default();
        let (old, new) = changed(json!({"auto_learn": true}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["auto_learn true"]);
        let fake = Fake::default();
        apply_changes(&fake, &new, &old).await.unwrap();
        assert_eq!(fake.done(), ["auto_learn false"]);
    }

    #[tokio::test]
    async fn a_new_dictation_mode_is_handed_to_the_controller() {
        let fake = Fake::default();
        let (old, new) = changed(json!({"dictation_mode": "hold"}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["dictation_mode hold"]);

        // and back: from Hold to Toggle
        let fake = Fake::default();
        apply_changes(&fake, &new, &old).await.unwrap();
        assert_eq!(fake.done(), ["dictation_mode toggle"]);

        // the same mode again, with something else changed: the controller is left alone
        let fake = Fake::default();
        let (old, new) = changed(json!({"dictation_mode": "toggle", "emblem_size": 194}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["overlay 194 on zh-TW"]);
    }

    #[tokio::test]
    async fn a_new_interface_language_goes_to_the_overlay_and_the_controller() {
        let fake = Fake::default();
        let (old, new) = changed(json!({"ui_language": "ja"}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(
            fake.done(),
            ["overlay 150 on ja", "ui_language ja", "tray_menu"]
        );

        // the same language again, with something else changed: the controller is left alone
        let fake = Fake::default();
        let (old, new) = changed(json!({"ui_language": "zh-TW", "emblem_size": 120}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["overlay 120 on zh-TW"]);

        // a refused change does not switch the language
        let fake = Fake::failing("autostart");
        let (old, new) = changed(json!({"ui_language": "en", "autostart": false}));
        assert!(apply_changes(&fake, &old, &new).await.is_err());
        assert_eq!(fake.done(), ["autostart false"]);
    }

    #[tokio::test]
    async fn a_refused_change_does_not_switch_the_dictation_mode() {
        let fake = Fake::failing("autostart");
        let (old, new) = changed(json!({"dictation_mode": "hold", "autostart": false}));
        assert!(apply_changes(&fake, &old, &new).await.is_err());
        assert_eq!(fake.done(), ["autostart false"]);
    }

    #[tokio::test]
    async fn a_refused_binding_changes_nothing_else() {
        let fake = Fake::failing("bindings");
        let (old, new) = changed(json!({"dictation_keys": ["F9"], "emblem_size": 194}));
        let err = apply_changes(&fake, &old, &new).await.unwrap_err();
        assert_eq!(err, "bindings failed");
        assert_eq!(fake.done(), ["bindings F9"]);
    }

    #[tokio::test]
    async fn a_failed_microphone_puts_the_old_bindings_back() {
        let fake = Fake::failing("microphone");
        let (old, new) =
            changed(json!({"dictation_keys": ["F9"], "microphone": "x", "emblem_size": 194}));
        assert!(apply_changes(&fake, &old, &new).await.is_err());
        assert_eq!(
            fake.done(),
            ["bindings F9", "microphone x", "bindings AltRight"]
        );
    }

    #[tokio::test]
    async fn a_failed_autostart_puts_back_the_bindings_and_the_microphone() {
        let fake = Fake::failing("autostart");
        let (old, new) = changed(json!({
            "dictation_keys": ["F9"],
            "microphone": "x",
            "autostart": false,
            "emblem_size": 194,
        }));
        assert!(apply_changes(&fake, &old, &new).await.is_err());
        assert_eq!(
            fake.done(),
            [
                "bindings F9",
                "microphone x",
                "autostart false",
                "microphone default",
                "bindings AltRight",
            ]
        );
    }

    #[tokio::test]
    async fn the_tray_menu_follows_the_microphone_and_the_language_and_nothing_else() {
        // It names the microphone in use and speaks the interface language.
        let fake = Fake::default();
        let (old, new) = changed(json!({"microphone": "耳機麥克風"}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["microphone 耳機麥克風", "tray_menu"]);

        // and back to the system's
        let fake = Fake::default();
        apply_changes(&fake, &new, &old).await.unwrap();
        assert_eq!(fake.done(), ["microphone default", "tray_menu"]);

        let fake = Fake::default();
        let (old, new) = changed(json!({"ui_language": "en"}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(
            fake.done(),
            ["overlay 150 on en", "ui_language en", "tray_menu"]
        );

        // both at once: drawn once, after both are in force
        let fake = Fake::default();
        let (old, new) = changed(json!({"ui_language": "ja", "microphone": "x"}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(
            fake.done(),
            [
                "microphone x",
                "overlay 150 on ja",
                "ui_language ja",
                "tray_menu"
            ]
        );

        // a change that fails is undone, and the menu is not drawn for it
        let fake = Fake::failing("autostart");
        let (old, new) =
            changed(json!({"ui_language": "en", "microphone": "x", "autostart": false}));
        assert!(apply_changes(&fake, &old, &new).await.is_err());
        assert!(!fake.done().contains(&"tray_menu".to_owned()));
    }

    #[tokio::test]
    async fn always_allowed_apps_removed_at_once_are_all_gone() {
        let app = |exe: &str| crate::device_settings::ComputerApp {
            exe: exe.to_owned(),
            name: exe.trim_end_matches(".exe").to_owned(),
        };
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("device.json");
        let settings = DeviceSettings {
            computer_apps: vec![app("a.exe"), app("b.exe"), app("c.exe")],
            ..DeviceSettings::default()
        };
        let store = DeviceStore::new(path.clone(), settings);
        let fake = Fake::default();
        // two quick removals: each takes its app off the list as it is when it runs
        let (first, second) = tokio::join!(
            remove_computer_app(&store, &fake, "a.exe"),
            remove_computer_app(&store, &fake, "b.exe"),
        );
        assert!(first.is_ok() && second.is_ok());
        assert_eq!(store.get().await.computer_apps, [app("c.exe")]);
        assert_eq!(DeviceSettings::load(&path).computer_apps, [app("c.exe")]);
        // an app that is not on the list changes nothing
        let same = remove_computer_app(&store, &fake, "nothing.exe")
            .await
            .unwrap();
        assert_eq!(same.computer_apps, [app("c.exe")]);
    }

    #[tokio::test]
    async fn changes_are_saved_and_returned() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("device.json");
        let store = DeviceStore::new(path.clone(), DeviceSettings::default());
        let fake = Fake::default();

        let saved = set_device_settings(&store, &fake, &json!({"emblem_size": 120}))
            .await
            .unwrap();
        assert_eq!(saved.emblem_size, 120);
        assert_eq!(store.get().await, saved);
        assert_eq!(DeviceSettings::load(&path), saved);
        assert_eq!(fake.done(), ["overlay 120 on zh-TW"]);
    }

    #[tokio::test]
    async fn the_dictation_mode_is_applied_and_saved() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("device.json");
        let store = DeviceStore::new(path.clone(), DeviceSettings::default());
        let fake = Fake::default();

        let saved = set_device_settings(&store, &fake, &json!({"dictation_mode": "hold"}))
            .await
            .unwrap();
        assert_eq!(saved.dictation_mode, DictationMode::Hold);
        assert_eq!(store.get().await.dictation_mode, DictationMode::Hold);
        assert_eq!(
            DeviceSettings::load(&path).dictation_mode,
            DictationMode::Hold
        );
        assert_eq!(fake.done(), ["dictation_mode hold"]);

        // a mode that does not exist is refused and changes nothing
        assert!(
            set_device_settings(&store, &fake, &json!({"dictation_mode": "tap"}))
                .await
                .is_err()
        );
        assert_eq!(store.get().await.dictation_mode, DictationMode::Hold);
        assert_eq!(fake.done(), ["dictation_mode hold"]);
    }

    #[tokio::test]
    async fn a_bad_patch_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("device.json");
        let store = DeviceStore::new(path.clone(), DeviceSettings::default());
        let fake = Fake::default();

        assert!(
            set_device_settings(&store, &fake, &json!({"emblem_size": 151}))
                .await
                .is_err()
        );
        assert_eq!(store.get().await, DeviceSettings::default());
        assert!(!path.exists());
        assert_eq!(fake.done(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn settings_that_could_not_be_applied_are_not_saved() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("device.json");
        let store = DeviceStore::new(path.clone(), DeviceSettings::default());
        let fake = Fake::failing("autostart");

        assert!(
            set_device_settings(&store, &fake, &json!({"autostart": false}))
                .await
                .is_err()
        );
        assert!(store.get().await.autostart);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn setting_what_is_already_set_does_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("device.json");
        let store = DeviceStore::new(path.clone(), DeviceSettings::default());
        let fake = Fake::default();
        set_device_settings(&store, &fake, &json!({"emblem_size": 150}))
            .await
            .unwrap();
        assert_eq!(fake.done(), Vec::<String>::new());
    }

    // ---- AltGr ----

    #[cfg(windows)]
    mod altgr {
        use super::super::*;
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            KLF_NOTELLSHELL, LoadKeyboardLayoutW, UnloadKeyboardLayout,
        };
        use windows::core::w;

        fn with_layout(id: windows::core::PCWSTR) -> Option<bool> {
            // SAFETY: `id` is a NUL-terminated string; the layout is unloaded again below.
            let hkl = unsafe { LoadKeyboardLayoutW(id, KLF_NOTELLSHELL) }.ok()?;
            let has = layout_has_altgr(hkl);
            // SAFETY: `hkl` came from LoadKeyboardLayoutW above. It fails if the layout is
            // also one the user has installed, which is fine.
            let _ = unsafe { UnloadKeyboardLayout(hkl) };
            Some(has)
        }

        #[test]
        fn the_us_layout_has_no_altgr() {
            let Some(has) = with_layout(w!("00000409")) else {
                return; // this machine cannot load the layout
            };
            assert!(!has);
        }

        #[test]
        fn the_german_layout_has_altgr() {
            let Some(has) = with_layout(w!("00000407")) else {
                return;
            };
            assert!(has);
        }

        #[test]
        fn the_command_answers_for_the_current_layout() {
            // Whatever the answer is on this machine, asking must not fail.
            let _ = layout_has_altgr(foreground_layout());
        }
    }
}
