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

const CORE_NOT_RUNNING: &str = "Raphael's core is not running";

static MONITORING: AtomicBool = AtomicBool::new(false);
static PRACTICE: AtomicBool = AtomicBool::new(false);
static AGENT_PAGE: AtomicBool = AtomicBool::new(false);
static FORWARDER: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TrayPage {
    Agent,
    History,
    Dictionary,
    Settings,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TrayAction {
    AddWord,
}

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

impl TryFrom<HotkeyEvent> for HotkeyKind {
    type Error = ();

    fn try_from(event: HotkeyEvent) -> Result<Self, Self::Error> {
        Ok(match event {
            HotkeyEvent::DictationDisabled => return Err(()),
            HotkeyEvent::DictationDown => Self::DictationDown,
            HotkeyEvent::DictationUp => Self::DictationUp,
            HotkeyEvent::AgentDown | HotkeyEvent::ConversationDown { .. } => Self::AgentDown,
            HotkeyEvent::AgentUp => Self::AgentUp,
            HotkeyEvent::PasteLast => Self::PasteLast,
            HotkeyEvent::Tidy => Self::Tidy,
            HotkeyEvent::Cancel => Self::Cancel,
            HotkeyEvent::CancelKey => Self::CancelKey,
            HotkeyEvent::CancelReset => Self::CancelReset,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DictationPhase {
    Listening,
    Processing,
    Pasted,
    Cancelled,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type")]
pub enum MainEvent {
    CoreReady,
    SetupMissing {
        missing: Value,
    },
    MemberActivity {
        member_id: u64,
        state: String,
        label: String,
    },
    DictationPasted {
        text: String,
    },
    Level {
        value: f32,
    },
    ModelProgress {
        name: String,
        done: u64,
        total: u64,
    },
    SkillImportProgress {
        import_id: String,
        step: String,
        done: Option<u64>,
        total: Option<u64>,
    },
    LearnLimited {
        app: String,
        reason: String,
    },
    TrayOpen {
        page: TrayPage,
        #[serde(skip_serializing_if = "Option::is_none")]
        action: Option<TrayAction>,
    },
    AgentTurn {
        turn_id: u64,
        member_id: u64,
    },
    ConversationsChanged {
        member_id: u64,
    },
    ProactiveChanged {
        task_id: u64,
        conversation_id: u64,
    },
    QuotaChanged,
    QuotaWarning {
        provider: String,
        period: String,
        remaining_percent: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        resets_at: Option<u64>,
    },
    ActionModeChanged,
    RoutinesChanged {
        member_id: u64,
    },
    RoomsChanged {
        room_id: u64,
    },
    MembersChanged,
    ProvidersChanged,
    KeychainRefused,
    SettingsChanged,
    ConnectionsChanged,
    BrainsChanged,
    MemoryChanged {
        member_id: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        space: Option<String>,
    },
    WorkerChanged {
        task_id: u64,
        state: String,
        running: bool,
    },
    DeviceCode {
        catalog_id: String,
        name: String,
        user_code: String,
        verification_uri: String,
        expires_in: u64,
    },
    DeviceDone {
        catalog_id: String,
    },
    ModelsFilled {
        source: String,
        roles: Vec<String>,
    },
    ConnectionLost {
        id: String,
        name: String,
    },
    Hotkey {
        kind: HotkeyKind,
    },
    Dictation {
        phase: DictationPhase,
        agent: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        member_id: Option<u64>,
    },
    AgentQuestion(AskPrompt),
    AgentQuestionClosed {
        id: String,
    },
    VoiceLevel {
        value: f32,
    },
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

const WAITING_MAX: usize = 8;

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

    fn deliver(&mut self, event: MainEvent) {
        if let Some(channel) = &self.channel {
            if channel.send(event.clone()).is_ok() {
                return;
            }
            self.channel = None;
        }
        if matches!(event, MainEvent::DictationPasted { .. }) {
            return;
        }
        if self.waiting.len() < WAITING_MAX {
            self.waiting.push(event);
        }
    }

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

pub fn tell_main_window(event: MainEvent) {
    PAGE.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .deliver(event);
}

pub fn practising() -> bool {
    PRACTICE.load(Ordering::SeqCst)
}

pub fn report_hotkey(event: HotkeyEvent) -> bool {
    let Ok(kind) = HotkeyKind::try_from(event) else {
        return true;
    };
    tell_main_window(MainEvent::Hotkey { kind });
    acts_on(event, practising())
}

fn acts_on(event: HotkeyEvent, practising: bool) -> bool {
    !practising || matches!(event, HotkeyEvent::Cancel)
}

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
const ALLOWED_METHODS: &[&str] = &[
    "agent.predict_next",
    "integrations.proposal",
    "keychain.ask_again",
    "computer.viewer_status",
    "computer.message_paths",
    "computer.teach",
    "computer.viewer_open",
    "computer.viewer_renew",
    "computer.viewer_control",
    "computer.viewer_close",
    "computer.viewer_clipboard",
    "computer.viewer_put_file",
    "computer.lifecycle",
    "computer.wallpaper",
    "folders.info",
    "folders.switch_branch",
    "folders.member",
    "pages.open",
    "pages.video_base",
    "pages.viewing",
    "pages.state",
    "owner_questions.answer",
    "owner_questions.bring",
    "pages.tool_call",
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
    "usage.analytics",
    "usage.context",
    "usage.by_tool",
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
    "worker.cancel",
    "worker.rerun",
    "memory.get",
    "memory.update",
    "memory.clear",
    "memory.summary_clear",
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
    "services.test_search",
    "members.list",
    "conversations.list",
    "conversations.clear",
    "agent.history.delete",
    "messages.search",
    "quota.list",
    "agent.react",
    "members.create",
    "members.greet",
    "members.update",
    "members.delete",
    "members.set_primary",
    "members.set_avatar",
    "members.set_cover",
    "members.picture",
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
    "routines.run",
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
    "safety.rules.list",
    "safety.rules.create",
    "safety.rules.update",
    "safety.rules.delete",
    "background.questions.list",
    "background.waiting.list",
    "background.answer",
    "proactive.overview",
    "proactive.task",
    "proactive.proposal_start",
    "proactive.proposal_like",
    "proactive.proposal_skip",
    "proactive.proposal_dismiss",
    "proactive.proposal_settle",
    "proactive.task_cancel",
    "proactive.task_finish",
    "proactive.task_continue",
    "proactive.step_answer",
    "proactive.step_assign",
    "proactive.builtin_set",
    "proactive.checkin",
];

const MEMORY_DOCUMENT_MAX: usize = 64_000;

const HISTORY_QUERY_MAX: usize = 200;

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

pub fn validate_core_call(method: &str, params: &Value) -> Result<(), String> {
    if method == "worker.cancel" {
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
        return Ok(());
    };
    let fine = match key {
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

#[tauri::command]
pub fn member_template_pending(webview: Webview) -> Result<Option<String>, String> {
    require_main(&webview)?;
    Ok(template_file::take())
}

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

pub const TYPED_MAX_CHARS: usize = 100_000;

const AGENT_OFF: &str = "拉斐爾現在無法回答問題";

pub const TYPED_MAX_ATTACHMENTS: usize = 20;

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

pub fn is_question_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub fn is_session_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b':'))
}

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

pub fn typed_quick(destination: Option<&str>) -> Result<bool, String> {
    match destination {
        None => Ok(false),
        Some(crate::dictation::QUICK_DESTINATION) => Ok(true),
        Some(_) => Err("invalid destination".to_owned()),
    }
}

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

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_ask_text(
    app: AppHandle,
    webview: Webview,
    text: String,
    attachments: Option<Vec<Value>>,
    member_id: Option<u64>,
    request_id: Option<String>,
    replace_turn_id: Option<u64>,
    resume_turn_id: Option<u64>,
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
    let text = typed_question_with(&text, !attachments.is_empty() || resume_turn_id.is_some())?;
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
            resume_turn_id,
            quote,
            conversation_id,
            quick,
        })
        .map_err(|_| "拉斐爾正在忙，請稍後再問".to_owned())?;
    if let Err(err) = turn.await {
        log::warn!("a typed question's task ended badly: {err}");
    }
    Ok(())
}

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

#[tauri::command]
pub fn agent_question_open(app: AppHandle, webview: Webview) -> Result<Option<AskPrompt>, String> {
    require_main(&webview)?;
    Ok(app
        .try_state::<DeskHandle>()
        .and_then(|desk| desk.0.open_question()))
}

#[tauri::command]
pub async fn agent_retract(
    app: AppHandle,
    webview: Webview,
    session_id: String,
    member_id: u64,
    turn_id: Option<u64>,
) -> Result<Value, String> {
    require_main(&webview)?;
    if !is_session_id(&session_id) {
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

#[tauri::command]
pub fn agent_page_shown(webview: Webview, shown: bool) -> Result<(), String> {
    require_main(&webview)?;
    AGENT_PAGE.store(shown, Ordering::SeqCst);
    Ok(())
}

pub fn agent_page_on_screen() -> bool {
    AGENT_PAGE.load(Ordering::SeqCst)
}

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
        "rooms.changed" => Some(MainEvent::RoomsChanged {
            room_id: params.get("room_id")?.as_u64()?,
        }),
        "members.changed" => Some(MainEvent::MembersChanged),
        "conversations.changed" => Some(MainEvent::ConversationsChanged {
            member_id: params.get("member_id").and_then(Value::as_u64).unwrap_or(0),
        }),
        "proactive.changed" => Some(MainEvent::ProactiveChanged {
            task_id: params.get("task_id").and_then(Value::as_u64).unwrap_or(0),
            conversation_id: params
                .get("conversation_id")
                .and_then(Value::as_u64)
                .unwrap_or(0),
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

#[tauri::command]
pub async fn main_events(
    app: AppHandle,
    webview: Webview,
    channel: Channel<MainEvent>,
) -> Result<(), String> {
    require_main(&webview)?;
    PRACTICE.store(false, Ordering::SeqCst);
    AGENT_PAGE.store(false, Ordering::SeqCst);
    PAGE.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .subscribe(channel.clone());
    if let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) {
        let active =
            window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
        crate::webview_power::main_active(&window, active);
    }
    let forwarder = tauri::async_runtime::spawn(async move {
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
                            break;
                        }
                    }
                }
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

pub trait Effects: Send + Sync {
    fn bindings(&self, bindings: &Bindings) -> impl Future<Output = Result<(), String>> + Send;
    fn microphone(&self, name: Option<&str>) -> impl Future<Output = Result<(), String>> + Send;
    fn autostart(&self, on: bool) -> Result<(), String>;
    fn overlay(&self, emblem_px: u32, subtitles: Subtitles, language: &str);
    fn theme(&self, appearance: Appearance);
    fn dictation_mode(&self, mode: DictationMode);
    fn ui_language(&self, language: &str);
    fn auto_learn(&self, on: bool);
    fn tray_menu(&self);
}

pub(crate) fn initial_hotkey_bindings(settings: &DeviceSettings) -> Bindings {
    Bindings {
        dictation_enabled: settings.dictation,
        ..Bindings::default()
    }
}

fn bindings_of(settings: &DeviceSettings) -> Bindings {
    Bindings {
        dictation_enabled: settings.dictation,
        dictation: settings.dictation_keys.clone(),
        paste_last: settings.paste_last_keys.clone(),
        agent: settings.agent_keys.clone(),
        tidy: settings.tidy_keys.clone(),
    }
}

pub async fn apply_changes<E: Effects>(
    effects: &E,
    old: &DeviceSettings,
    new: &DeviceSettings,
) -> Result<(), String> {
    let bindings_changed = old.dictation != new.dictation
        || old.dictation_keys != new.dictation_keys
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
    let learning_enabled = new.dictation && new.auto_learn;
    if (old.dictation && old.auto_learn) != learning_enabled {
        effects.auto_learn(learning_enabled);
    }
    if microphone_changed || old.ui_language != new.ui_language || old.dictation != new.dictation {
        effects.tray_menu();
    }
    Ok(())
}

pub async fn set_device_settings<E: Effects>(
    store: &DeviceStore,
    effects: &E,
    patch: &Value,
) -> Result<DeviceSettings, String> {
    change_device_settings(store, effects, |_| Ok(patch.clone())).await
}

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
    new.save(store.path()).map_err(|err| {
        log::error!("could not save {}: {err}", store.path().display());
        format!("設定已經生效，但無法存檔：{err}")
    })?;
    Ok(new)
}

pub async fn set_microphone(app: &AppHandle, name: Option<&str>) -> Result<(), String> {
    let store = app
        .try_state::<DeviceStore>()
        .ok_or("the device settings are not loaded")?;
    let effects = AppEffects { app: app.clone() };
    set_device_settings(&store, &effects, &json!({ "microphone": name })).await?;
    Ok(())
}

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

#[tauri::command]
pub async fn device_settings_get(
    webview: Webview,
    store: State<'_, DeviceStore>,
) -> Result<DeviceSettings, String> {
    require_main(&webview)?;
    Ok(store.get().await)
}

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

struct AppEffects {
    app: AppHandle,
}

impl AppEffects {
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
        run_blocking(move || hotkeys.update_bindings(&bindings)).await
    }

    async fn microphone(&self, name: Option<&str>) -> Result<(), String> {
        let Some(core) = self.app.try_state::<Arc<CoreProcess>>() else {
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
        crate::tray::refresh(&self.app);
    }
}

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

async fn run_blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| format!("a background task failed: {err}"))?
}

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

#[tauri::command]
pub fn hotkeys_pause(app: AppHandle, webview: Webview, paused: bool) -> Result<(), String> {
    require_main(&webview)?;
    let hotkeys = app
        .try_state::<Arc<HotkeyService>>()
        .ok_or("全域快捷鍵沒有啟動")?;
    hotkeys.set_paused(paused);
    Ok(())
}

#[tauri::command]
pub fn hotkeys_practice(webview: Webview, on: bool) -> Result<(), String> {
    require_main(&webview)?;
    PRACTICE.store(on, Ordering::SeqCst);
    Ok(())
}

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
    if parsed.scheme() == "tel" {
        return crate::phone::is_call_link(url);
    }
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

#[tauri::command]
pub async fn reveal_attachment(app: AppHandle, webview: Webview, id: String) -> Result<(), String> {
    require_main(&webview)?;
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    let original = core
        .call("attachments.original", json!({"id": id}))
        .await
        .map_err(|_| "file unavailable".to_owned())?;
    let result = core
        .call(
            "computer.team_file",
            json!({"path": original.get("path"), "member_id": original.get("member")}),
        )
        .await
        .map_err(|_| "file unavailable".to_owned())?;
    let found = result
        .get("path")
        .and_then(Value::as_str)
        .ok_or("file unavailable")?;
    show_in_folder(found)
}

#[tauri::command]
pub async fn save_attachment(
    app: AppHandle,
    webview: Webview,
    id: String,
    name: Option<String>,
) -> Result<bool, String> {
    require_main(&webview)?;
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    let result = core
        .call("attachments.copy", json!({"id": id, "name": name}))
        .await
        .map_err(|_| "attachment unavailable".to_owned())?;
    let source = PathBuf::from(
        result
            .get("path")
            .and_then(Value::as_str)
            .ok_or("attachment unavailable")?,
    );
    let file_name = source
        .file_name()
        .ok_or("attachment unavailable")?
        .to_string_lossy()
        .into_owned();
    let downloads = app.path().download_dir().ok();
    let window = webview.window();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let mut picker = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(file_name);
        if let Some(folder) = downloads {
            picker = picker.set_directory(folder);
        }
        let Some(chosen) = picker.blocking_save_file() else {
            return Ok(false);
        };
        let path = chosen
            .into_path()
            .map_err(|_| "invalid save location".to_owned())?;
        std::fs::copy(&source, &path).map_err(|_| "could not save the file".to_owned())?;
        if let Err(error) = show_in_folder(&path.to_string_lossy()) {
            log::warn!("the saved file could not be shown in its folder: {error}");
        }
        Ok(true)
    })
    .await
    .map_err(|err| format!("a background task failed: {err}"))?
}

fn picture_parts(body: &[u8]) -> Option<(String, &[u8])> {
    let split = body.iter().position(|byte| *byte == 0)?;
    let picture = &body[split + 1..];
    if picture.is_empty() || picture.len() > 64 * 1024 * 1024 {
        return None;
    }
    let name: String = String::from_utf8_lossy(&body[..split])
        .chars()
        .map(|c| {
            if c.is_control() || r#"\/:*?"<>|"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = name.trim().trim_matches('.').to_owned();
    Some((
        if name.is_empty() {
            "image.png".to_owned()
        } else {
            name
        },
        picture,
    ))
}

#[tauri::command]
pub async fn save_picture(
    app: AppHandle,
    webview: Webview,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    require_main(&webview)?;
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("invalid picture".to_owned());
    };
    let (file_name, picture) = picture_parts(body).ok_or("invalid picture")?;
    let picture = picture.to_vec();
    let downloads = app.path().download_dir().ok();
    let window = webview.window();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let mut picker = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(file_name);
        if let Some(folder) = downloads {
            picker = picker.set_directory(folder);
        }
        let Some(chosen) = picker.blocking_save_file() else {
            return Ok(false);
        };
        let path = chosen
            .into_path()
            .map_err(|_| "invalid save location".to_owned())?;
        std::fs::write(&path, picture).map_err(|_| "could not save the file".to_owned())?;
        if let Err(error) = show_in_folder(&path.to_string_lossy()) {
            log::warn!("the saved file could not be shown in its folder: {error}");
        }
        Ok(true)
    })
    .await
    .map_err(|err| format!("a background task failed: {err}"))?
}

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

const REPORT_FILE_MAX: usize = 2 * 1024 * 1024;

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

#[tauri::command]
pub fn main_window_forward(webview: Webview) -> Result<(), String> {
    let lifecycle_journey = crate::native_journey()
        && std::env::var_os("RAPHAEL_TEST_NATIVE_WINDOW_LIFECYCLE")
            .is_some_and(|value| value == "1");
    if !native_learned_forward_allowed(webview.label(), lifecycle_journey) {
        require_main(&webview)?;
    }
    crate::show_main_window(webview.app_handle());
    Ok(())
}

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

const PASTE_MAX_CHARS: usize = 1_000_000;

#[tauri::command]
pub fn owner_clipboard_text(webview: Webview) -> Result<Option<String>, String> {
    require_main(&webview)?;
    #[cfg(windows)]
    {
        crate::paste::read_clipboard_text(PASTE_MAX_CHARS)
    }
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

#[cfg(windows)]
fn foreground_layout() -> windows::Win32::UI::Input::KeyboardAndMouse::HKL {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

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

#[cfg(windows)]
fn layout_has_altgr(hkl: windows::Win32::UI::Input::KeyboardAndMouse::HKL) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MAPVK_VK_TO_VSC, MapVirtualKeyExW, ToUnicodeEx, VK_CONTROL, VK_LCONTROL, VK_MENU, VK_RMENU,
    };

    let mut state = [0u8; 256];
    for key in [VK_CONTROL, VK_LCONTROL, VK_MENU, VK_RMENU] {
        state[usize::from(key.0)] = 0x80;
    }
    let keys = (0x30u32..=0x39)
        .chain(0x41..=0x5A)
        .chain(0xBA..=0xC0)
        .chain(0xDB..=0xDF)
        .chain([0xE2]);
    for key in keys {
        let produced = unsafe {
            let scan = MapVirtualKeyExW(key, MAPVK_VK_TO_VSC, Some(hkl));
            let mut buffer = [0u16; 8];
            let count = ToUnicodeEx(key, scan, &state, &mut buffer, 4, Some(hkl));
            match usize::try_from(count) {
                Ok(count) => buffer[..count.min(buffer.len())]
                    .iter()
                    .any(|&unit| unit >= 0x20 && unit != 0x7F),
                Err(_) => true,
            }
        };
        if produced {
            return true;
        }
    }
    false
}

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

pub fn start(app: &AppHandle, read: DeviceSettings) {
    let settings = app.state::<DeviceStore>().try_get().unwrap_or(read);
    apply_saved(app, &settings);
    crate::tray::refresh(app);
    watch_core(app);
}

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
    ) && let Err(err) = effects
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
    if settings.dictation && settings.auto_learn {
        effects.auto_learn(true);
    }
    if !cfg!(debug_assertions)
        && let Err(err) = effects.autostart(settings.autostart)
    {
        log::warn!("{err}");
    }
}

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

async fn restore_from(app: &AppHandle) {
    let Some(core) = app.try_state::<Arc<CoreProcess>>() else {
        return;
    };
    let microphone = match app.try_state::<DeviceStore>() {
        Some(store) => store.get().await.microphone,
        None => None,
    };
    restore_core(core.inner().as_ref(), microphone.as_deref(), &MONITORING).await;
    crate::tray::rescan(app);
}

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
                "reveal_attachment",
                "save_attachment",
                "save_picture",
                "schedule_keep_awake_get",
                "schedule_keep_awake_set",
                "show_template_export",
                "window_hotkey",
            ]
        );
    }

    #[test]
    fn a_picture_from_the_composer_keeps_a_safe_name_and_its_bytes() {
        assert_eq!(
            picture_parts(b"a/b:c.png\0\x89PNG"),
            Some(("a_b_c.png".to_owned(), &b"\x89PNG"[..]))
        );
        assert_eq!(
            picture_parts(b"\0x"),
            Some(("image.png".to_owned(), &b"x"[..]))
        );
        assert_eq!(picture_parts(b"name.png\0"), None);
        assert_eq!(picture_parts(b"no separator"), None);
    }

    #[test]
    fn an_attachment_is_granted_to_the_media_protocol_not_the_asset_protocol() {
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
        assert!(!is_allowed_method("pages.export"));
        assert!(is_allowed_method("pages.open"));
        assert!(is_allowed_method("pages.video_base"));
        assert!(is_allowed_method("pages.viewing"));
        assert!(is_allowed_method("pages.state"));
    }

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
    fn proactive_methods_are_main_window_methods_and_a_change_names_only_its_task() {
        for method in [
            "proactive.overview",
            "proactive.task",
            "proactive.proposal_start",
            "proactive.proposal_like",
            "proactive.proposal_skip",
            "proactive.proposal_dismiss",
            "proactive.proposal_settle",
            "proactive.task_cancel",
            "proactive.task_finish",
            "proactive.task_continue",
            "proactive.step_answer",
            "proactive.step_assign",
            "proactive.builtin_set",
            "proactive.checkin",
        ] {
            assert!(is_allowed_method(method), "{method}");
        }
        for method in [
            "proactive",
            "proactive.",
            "proactive.propose",
            "proactive.plan",
            "proactive.proposal_open",
            "proactive.task_start",
        ] {
            assert!(!is_allowed_method(method), "{method}");
        }
        let event = main_event_from(
            &notification(
                "proactive.changed",
                json!({"task_id": 4, "conversation_id": 9, "title": "private"}),
            ),
            true,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            json!({"type": "ProactiveChanged", "task_id": 4, "conversation_id": 9})
        );
        let bare = main_event_from(&notification("proactive.changed", json!({})), true).unwrap();
        assert_eq!(
            serde_json::to_value(bare).unwrap(),
            json!({"type": "ProactiveChanged", "task_id": 0, "conversation_id": 0})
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
        for method in [
            "services.status",
            "services.set_key",
            "services.clear_key",
            "services.test_search",
        ] {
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
    fn a_message_from_a_messaging_app_or_a_room_can_be_taken_back_by_its_session() {
        for id in [
            "6f1c2a9e-4b7d-4c1e-9f3a-2d5b8e7c0a11",
            "member:53:telegram:8375322134",
            "telegram:-1001234567890",
            "room:9:99:9",
        ] {
            assert!(is_session_id(id), "{id}");
        }
        for id in [
            "",
            "a b",
            "../x",
            "c-1\n",
            "問",
            &"a".repeat(129),
            "x;y",
            "a/b",
        ] {
            assert!(!is_session_id(id), "{id:?}");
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

    #[test]
    fn only_main_window_methods_are_allowed() {
        assert!(is_allowed_method("history.list") && is_allowed_method("audio.monitor"));
        assert!(
            !is_allowed_method("dictation.start") && !is_allowed_method("brain.finalize_dictation")
        );
    }

    #[test]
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
        for retired in [
            "usage.runs",
            "usage.export",
            "usage.clear",
            "home.overview",
            "calendar.add",
            "calendar.update",
            "calendar.delete",
        ] {
            assert!(!is_allowed_method(retired), "{retired}");
        }
        assert!(is_allowed_method("usage.allowances"));
        assert!(is_allowed_method("usage.analytics"));
        assert!(validate_core_call("usage.analytics", &json!({"range": "30d"})).is_ok());
        assert!(is_allowed_method("usage.context"));
        assert!(validate_core_call("usage.context", &json!({"conversation_id": 1})).is_ok());
        assert!(is_allowed_method("usage.by_tool"));
        assert!(validate_core_call("usage.by_tool", &json!({"range": "7d"})).is_ok());
        assert!(ensure_caller(crate::MAIN_WINDOW, crate::MAIN_WINDOW).is_ok());
        assert!(ensure_caller("overlay", crate::MAIN_WINDOW).is_err());
        assert!(ensure_caller("worker", crate::MAIN_WINDOW).is_err());
    }

    #[test]
    fn the_main_window_reads_the_conversations_but_never_asks_raphael() {
        for method in [
            "agent.history.list",
            "agent.history.search",
            "agent.history.clear",
        ] {
            assert!(is_allowed_method(method), "{method}");
        }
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
        assert_eq!(
            main_event_from(
                &notification("models.missing", json!({"role": "cleanup"})),
                false
            ),
            None
        );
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
            "services.test_search",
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
            "dictation.tidy",
            "agent.ask",
            "agent.confirm",
            "agent.cancel",
            "brain.finalize_dictation",
            "integrations",
            "integrations.",
            "Integrations.catalog",
            "xintegrations.catalog",
            "toolsets",
            "toolsets.",
            "Toolsets.list",
            "xtoolsets.list",
            "audio.set_device",
            "audio.start",
            "speech.",
            "pricing.get",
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
        assert!(set("something_else", json!(1)).is_ok());
        assert!(validate_core_call("settings.set", &json!({})).is_ok());
    }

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
            assert_eq!(HotkeyKind::try_from(event), Ok(kind));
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
        assert!(!practising());
        PRACTICE.store(true, Ordering::SeqCst);
        assert!(practising());
        PRACTICE.store(false, Ordering::SeqCst);
        assert!(!practising());
    }

    fn limited(app: &str) -> MainEvent {
        MainEvent::LearnLimited {
            app: app.to_owned(),
            reason: "accessibility_off".to_owned(),
        }
    }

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

    #[derive(Default)]
    struct Fake {
        log: Mutex<Vec<String>>,
        fail: Option<&'static str>,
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

    #[tokio::test(flavor = "current_thread")]
    async fn blocking_work_does_not_hold_up_the_runtime() {
        use std::time::{Duration, Instant};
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
                dictation_enabled: true,
                dictation: vec!["AltRight".to_owned()],
                paste_last: vec!["AltRight+V".to_owned()],
                agent: vec!["F8".to_owned()],
                tidy: vec!["AltRight+T".to_owned()],
            }
        );
        assert_eq!(bindings_of(&DeviceSettings::default()), Bindings::default());

        let fake = Fake::failing("bindings");
        let (old, new) = changed(json!({"agent_keys": ["F8"], "emblem_size": 194}));
        assert!(apply_changes(&fake, &old, &new).await.is_err());
        assert_eq!(fake.done(), ["bindings AltRight"]);
    }

    #[tokio::test]
    async fn dictation_switch_updates_the_hotkeys_without_rewriting_saved_bindings() {
        let fake = Fake::default();
        let mut on = DeviceSettings::default();
        on.apply_patch(&json!({
            "dictation_keys": ["F9"], "paste_last_keys": ["F10"], "tidy_keys": ["F11"], "agent_keys": ["F8"]
        }))
        .unwrap();
        let mut off = on.clone();
        off.apply_patch(&json!({"dictation": false})).unwrap();

        apply_changes(&fake, &on, &off).await.unwrap();
        assert_eq!(fake.done(), ["bindings F9", "tray_menu"]);
        let disabled = fake.bound.lock().unwrap().clone().unwrap();
        assert_ne!(disabled, bindings_of(&on));
        assert_eq!(disabled.agent, ["F8"]);
        assert_eq!(off.dictation_keys, ["F9"]);
        assert_eq!(off.paste_last_keys, ["F10"]);
        assert_eq!(off.tidy_keys, ["F11"]);

        apply_changes(&fake, &off, &on).await.unwrap();
        assert_eq!(fake.bound.lock().unwrap().as_ref(), Some(&bindings_of(&on)));
    }

    #[tokio::test]
    async fn a_changed_tidy_key_is_handed_to_the_hotkeys_with_the_others() {
        let fake = Fake::default();
        let (old, new) = changed(json!({"tidy_keys": ["F8"]}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["bindings AltRight"]);
        assert_eq!(fake.bound.lock().unwrap().clone().unwrap().tidy, ["F8"]);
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

        let fake = Fake::default();
        apply_changes(&fake, &new, &old).await.unwrap();
        assert_eq!(fake.done(), ["dictation_mode toggle"]);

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

        let fake = Fake::default();
        let (old, new) = changed(json!({"ui_language": "zh-TW", "emblem_size": 120}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["overlay 120 on zh-TW"]);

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
        let fake = Fake::default();
        let (old, new) = changed(json!({"microphone": "耳機麥克風"}));
        apply_changes(&fake, &old, &new).await.unwrap();
        assert_eq!(fake.done(), ["microphone 耳機麥克風", "tray_menu"]);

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
        let (first, second) = tokio::join!(
            remove_computer_app(&store, &fake, "a.exe"),
            remove_computer_app(&store, &fake, "b.exe"),
        );
        assert!(first.is_ok() && second.is_ok());
        assert_eq!(store.get().await.computer_apps, [app("c.exe")]);
        assert_eq!(DeviceSettings::load(&path).computer_apps, [app("c.exe")]);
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

    #[cfg(windows)]
    mod altgr {
        use super::super::*;
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            KLF_NOTELLSHELL, LoadKeyboardLayoutW, UnloadKeyboardLayout,
        };
        use windows::core::w;

        fn with_layout(id: windows::core::PCWSTR) -> Option<bool> {
            let hkl = unsafe { LoadKeyboardLayoutW(id, KLF_NOTELLSHELL) }.ok()?;
            let has = layout_has_altgr(hkl);
            let _ = unsafe { UnloadKeyboardLayout(hkl) };
            Some(has)
        }

        #[test]
        fn the_us_layout_has_no_altgr() {
            let Some(has) = with_layout(w!("00000409")) else {
                return;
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
            let _ = layout_has_altgr(foreground_layout());
        }
    }
}
