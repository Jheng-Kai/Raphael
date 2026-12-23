mod frame;
pub(crate) mod mouse;
#[cfg(any(windows, test))]
mod recovery;
#[cfg_attr(not(windows), allow(dead_code))]
mod screen;
#[cfg_attr(not(windows), allow(dead_code))]
mod sight;

use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
    time::Instant,
};

use serde::Serialize;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalRect, PhysicalSize, Position, Size, Webview,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, ipc::Channel,
};
use tokio::sync::mpsc::UnboundedSender;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Listening,
    Thinking,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Transcribing,
    Cleaning,
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Progress {
    pub stage: Stage,
    pub done: u32,
    pub total: u32,
    pub audio_seconds: f32,
}

impl Progress {
    pub const DONE: Progress = Progress {
        stage: Stage::Done,
        done: 0,
        total: 0,
        audio_seconds: 0.0,
    };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Tier {
    T2,
    T3,
}

impl Tier {
    pub fn parse(tier: &str) -> Self {
        match tier {
            "T2" => Tier::T2,
            _ => Tier::T3,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AskPrompt {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<u64>,
    pub tier: Tier,
    pub prefix: String,
    pub text: String,
    pub yes: String,
    pub no: String,
    pub timeout_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub always: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drafts: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub groups: Option<Vec<serde_json::Value>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum OverlayEvent {
    CancelKey {
        reset: bool,
    },
    Mouse {
        revision: u64,
    },
    #[cfg(any(windows, test))]
    FrameProbe {
        id: u64,
        hidden: bool,
        watch_end: bool,
        again: bool,
    },
    Show {
        mode: Mode,
        #[serde(skip_serializing_if = "Option::is_none")]
        line: Option<String>,
    },
    Mode {
        mode: Mode,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        quiet: bool,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        lines: Vec<String>,
    },
    Level {
        value: f32,
    },
    Progress(Progress),
    Step {
        text: String,
        language: String,
    },
    Notice {
        text: String,
    },
    Learned {
        text: String,
    },
    Say {
        prefix: String,
        text: String,
    },
    Ask(AskPrompt),
    Complete,
    Hide,
    Operate {
        line: String,
    },
    Settings {
        px: u32,
        subtitles: String,
        language: String,
    },
    Avatar,
}

pub trait OverlayApi: Send + Sync + 'static {
    fn cancel_key(&self, _reset: bool) {}
    fn show(&self, mode: Mode);
    fn greet(&self, line: &str);
    fn set_mode(&self, mode: Mode);
    fn think_quietly(&self, lines: &[&str]);
    fn step(&self, text: &str, _language: &str) {
        self.think_quietly(&[text]);
    }
    fn level(&self, value: f32);
    fn notice(&self, text: &str);
    fn learned_notice(&self, text: &str) {
        self.notice(text);
    }
    fn learned_batch(&self, text: &str, _words: &[String], _undo: Option<&str>, _language: &str) {
        self.learned_notice(text);
    }
    fn say(&self, prefix: &str, text: &str);
    fn ask(&self, prompt: &AskPrompt);
    fn hide(&self);
    fn complete(&self) {
        self.hide();
    }
    fn progress(&self, progress: Progress);
    fn operate(&self, line: &str) {
        self.notice(line);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl From<&PhysicalRect<i32, u32>> for Rect {
    fn from(rect: &PhysicalRect<i32, u32>) -> Self {
        Rect {
            x: rect.position.x,
            y: rect.position.y,
            w: rect.size.width as i32,
            h: rect.size.height as i32,
        }
    }
}

fn bounds(target: Rect, scale: f64, points: bool) -> (Size, Position) {
    let size = PhysicalSize::new(target.w as u32, target.h as u32);
    let position = PhysicalPosition::new(target.x, target.y);
    if points {
        (
            size.to_logical::<f64>(scale).into(),
            position.to_logical::<f64>(scale).into(),
        )
    } else {
        (size.into(), position.into())
    }
}

pub(crate) fn set_bounds(window: &WebviewWindow, target: Rect, scale: f64) -> tauri::Result<()> {
    let (size, position) = bounds(target, scale, cfg!(target_os = "macos"));
    window.set_size(size)?;
    window.set_position(position)
}

const WINDOW_WIDTH: f64 = 540.0;
const SUBTITLE_ROOM: f64 = 40.0;
const CONFIRMATION_ROOM: f64 = 300.0;
const RIGHT_GAP: f64 = 18.0;
const BOTTOM_GAP: f64 = 12.0;
const CANVAS_RATIO: f64 = 1.3;

pub fn place(work: Rect, emblem_px: u32, scale: f64) -> Rect {
    let e = f64::from(emblem_px);
    let canvas = (CANVAS_RATIO * e).round();
    let margin = (canvas - e) / 2.0;
    let w = (WINDOW_WIDTH * scale).round() as i32;
    let h = ((canvas + SUBTITLE_ROOM) * scale).round() as i32;
    let right =
        (f64::from(work.x) + f64::from(work.w) + (margin - RIGHT_GAP) * scale).round() as i32;
    let bottom =
        (f64::from(work.y) + f64::from(work.h) + (margin - BOTTOM_GAP) * scale).round() as i32;
    Rect {
        x: right - w,
        y: bottom - h,
        w,
        h,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Placement {
    pub work: Rect,
    pub window: Rect,
    pub canvas: i32,
}

pub(crate) fn placement(work: Rect, emblem_px: u32, scale: f64) -> Placement {
    let canvas = (CANVAS_RATIO * f64::from(emblem_px)).round();
    Placement {
        work,
        window: place(work, emblem_px, scale),
        canvas: (canvas * scale).round() as i32,
    }
}

fn confirmation_placement(mut placement: Placement, scale: f64) -> Placement {
    let extra = ((CONFIRMATION_ROOM - SUBTITLE_ROOM) * scale).round() as i32;
    placement.window.y -= extra;
    placement.window.h += extra;
    placement
}

pub(crate) fn takes_clicks(event: &OverlayEvent) -> Option<bool> {
    match event {
        OverlayEvent::Ask(_) | OverlayEvent::Show { .. } | OverlayEvent::Mode { .. } => Some(false),
        OverlayEvent::Say { .. } => Some(false),
        OverlayEvent::Notice { .. }
        | OverlayEvent::Operate { .. }
        | OverlayEvent::Complete
        | OverlayEvent::Hide => Some(false),
        OverlayEvent::Step { .. }
        | OverlayEvent::Level { .. }
        | OverlayEvent::Progress(_)
        | OverlayEvent::Learned { .. }
        | OverlayEvent::Settings { .. }
        | OverlayEvent::CancelKey { .. }
        | OverlayEvent::Mouse { .. }
        | OverlayEvent::Avatar => None,
        #[cfg(any(windows, test))]
        OverlayEvent::FrameProbe { .. } => None,
    }
}

const BACKLOG_MAX: usize = 16;

struct Bus {
    subscribers: Vec<(String, Channel<OverlayEvent>)>,
    settings: OverlayEvent,
    backlog: VecDeque<OverlayEvent>,
    backlog_warned: bool,
    #[cfg(windows)]
    recovery: recovery::Recovery,
}

impl OverlayEvent {
    fn kind(&self) -> &'static str {
        match self {
            OverlayEvent::Mouse { .. } => "mouse",
            #[cfg(any(windows, test))]
            OverlayEvent::FrameProbe { .. } => "frameprobe",
            OverlayEvent::Show { .. } => "show",
            OverlayEvent::Mode { .. } => "mode",
            OverlayEvent::Level { .. } => "level",
            OverlayEvent::Progress(_) => "progress",
            OverlayEvent::Step { .. } => "step",
            OverlayEvent::Notice { .. } => "notice",
            OverlayEvent::Learned { .. } => "learned",
            OverlayEvent::Say { .. } => "say",
            OverlayEvent::Ask(_) => "ask",
            OverlayEvent::Complete => "complete",
            OverlayEvent::Hide => "hide",
            OverlayEvent::Operate { .. } => "operate",
            OverlayEvent::Settings { .. } => "settings",
            OverlayEvent::Avatar => "avatar",
            OverlayEvent::CancelKey { .. } => "cancelkey",
        }
    }
}

impl Bus {
    fn new(emblem_px: u32, subtitles: &str, language: &str) -> Self {
        Bus {
            subscribers: Vec::new(),
            settings: OverlayEvent::Settings {
                px: emblem_px,
                subtitles: subtitles.to_owned(),
                language: language.to_owned(),
            },
            backlog: VecDeque::new(),
            backlog_warned: false,
            #[cfg(windows)]
            recovery: recovery::Recovery::default(),
        }
    }

    fn publish(&mut self, event: OverlayEvent) {
        if matches!(event, OverlayEvent::Settings { .. }) {
            self.settings = event.clone();
        }
        let kind = event.kind();
        #[cfg(any(windows, test))]
        if matches!(event, OverlayEvent::FrameProbe { .. }) && self.subscribers.is_empty() {
            return;
        }
        if self.subscribers.is_empty() {
            match event {
                OverlayEvent::Settings { .. }
                | OverlayEvent::Avatar
                | OverlayEvent::CancelKey { .. }
                | OverlayEvent::Level { .. }
                | OverlayEvent::Progress(_) => {}
                _ => {
                    if self.backlog_warned {
                        log::debug!("overlay: no page is listening, \"{kind}\" waits");
                    } else {
                        self.backlog_warned = true;
                        log::warn!(
                            "overlay: no page is listening, the \"{kind}\" event waits for one \
                             (the overlay page has not loaded yet or could not subscribe)"
                        );
                    }
                    if self.backlog.len() >= BACKLOG_MAX {
                        self.backlog.pop_front();
                    }
                    self.backlog.push_back(event);
                }
            }
            return;
        }
        if matches!(event, OverlayEvent::Level { .. }) {
            log::trace!("overlay: \"{kind}\" to {} page(s)", self.subscribers.len());
        } else {
            log::debug!("overlay: \"{kind}\" to {} page(s)", self.subscribers.len());
        }
        self.subscribers
            .retain(|(label, channel)| match channel.send(event.clone()) {
                Ok(()) => true,
                Err(err) => {
                    log::warn!("the overlay page \"{label}\" does not take events any more: {err}");
                    false
                }
            });
    }

    fn publish_scene(&mut self, event: OverlayEvent) {
        #[cfg(windows)]
        let probe = self
            .recovery
            .track(&event, Instant::now(), !self.subscribers.is_empty());
        self.publish(event);
        #[cfg(windows)]
        if let Some(probe) = probe {
            self.publish(probe);
        }
    }

    fn subscribe(&mut self, label: &str, channel: Channel<OverlayEvent>) {
        self.subscribers.retain(|(known, _)| known != label);
        let mut alive = channel.send(self.settings.clone()).is_ok();
        while alive && let Some(event) = self.backlog.pop_front() {
            alive = channel.send(event).is_ok();
        }
        if alive {
            log::info!("overlay: the page \"{label}\" subscribed");
            self.subscribers.push((label.to_owned(), channel));
            self.backlog_warned = false;
        } else {
            log::warn!("the overlay page \"{label}\" went away while it subscribed");
        }
    }
}

#[derive(Clone)]
struct NativeWindow {
    window: WebviewWindow,
    hwnd: Option<isize>,
    mouse: Arc<mouse::Mouse>,
    #[cfg(windows)]
    visible: Arc<AtomicBool>,
}

pub struct Overlay {
    app: AppHandle,
    window: Mutex<Option<NativeWindow>>,
    #[cfg(windows)]
    watchdog_posted: AtomicBool,
    emblem_px: AtomicU32,
    question_open: AtomicBool,
    bus: Mutex<Bus>,
    born: Instant,
    last_sight_ms: AtomicU64,
}

const SIGHT_EVERY_MS: u64 = 2_000;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Overlay {
    pub fn create(
        app: &AppHandle,
        emblem_px: u32,
        subtitles: &str,
        language: &str,
    ) -> tauri::Result<Arc<Self>> {
        let window = Self::create_window(app, true)?;
        let overlay = Arc::new(Overlay {
            app: app.clone(),
            window: Mutex::new(Some(window)),
            #[cfg(windows)]
            watchdog_posted: AtomicBool::new(false),
            emblem_px: AtomicU32::new(emblem_px),
            question_open: AtomicBool::new(false),
            bus: Mutex::new(Bus::new(emblem_px, subtitles, language)),
            born: Instant::now(),
            last_sight_ms: AtomicU64::new(0),
        });
        overlay.place_window();
        #[cfg(windows)]
        overlay.watch_frames();
        Ok(overlay)
    }

    fn create_window(app: &AppHandle, visible: bool) -> tauri::Result<NativeWindow> {
        let window = WebviewWindowBuilder::new(
            app,
            crate::OVERLAY_WINDOW,
            WebviewUrl::App("overlay.html".into()),
        )
        .title("Raphael overlay")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focusable(false)
        .theme(
            app.get_webview_window(crate::MAIN_WINDOW)
                .and_then(|main| main.theme().ok()),
        )
        .focused(false)
        .visible(visible)
        .resizable(false)
        .no_redirection_bitmap(true)
        .data_directory(crate::webview_data_dir(app)?)
        .additional_browser_args(crate::WEBVIEW_ARGS)
        .build()?;

        if let Err(err) = window.set_ignore_cursor_events(true) {
            if let Err(err) = window.destroy() {
                log::warn!("could not close the overlay window either: {err}");
            }
            return Err(err);
        }
        apply_passive_style(&window);
        crate::webview_power::low_memory(&window, true);
        let hwnd = native_handle(&window);
        if let Some(hwnd) = hwnd {
            screen::watch(&window, hwnd);
        }

        let mouse = app.state::<mouse::Windows>().register(&window);
        Ok(NativeWindow {
            window,
            hwnd,
            mouse,
            #[cfg(windows)]
            visible: Arc::new(AtomicBool::new(visible)),
        })
    }

    fn current_window(&self) -> Option<NativeWindow> {
        lock(&self.window).clone()
    }

    #[cfg(windows)]
    fn watch_frames(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                let Some(overlay) = weak.upgrade() else {
                    return;
                };
                if !lock(&overlay.bus).recovery.due(Instant::now())
                    || overlay.watchdog_posted.swap(true, Ordering::AcqRel)
                {
                    continue;
                }
                let next = overlay.clone();
                if overlay
                    .app
                    .run_on_main_thread(move || {
                        next.recover_frame();
                        next.watchdog_posted.store(false, Ordering::Release);
                    })
                    .is_err()
                {
                    return;
                }
            }
        });
    }

    #[cfg(windows)]
    fn recover_frame(self: &Arc<Self>) {
        use recovery::Action;

        let action = lock(&self.bus).recovery.tick(Instant::now());
        let native = self.current_window();
        if matches!(action, Some(Action::Expire)) {
            let mut bus = lock(&self.bus);
            if bus.recovery.native_hidden() && !bus.recovery.has_scene() {
                bus.publish(OverlayEvent::Hide);
            }
        }
        if action == Some(Action::Recreate) {
            log::warn!("overlay recovery: replacing the overlay window");
            lock(&self.bus).subscribers.clear();
            if let Some(native) = native {
                native.set_visible(false);
                if let Err(err) = native.window.destroy() {
                    log::warn!("overlay recovery: could not destroy the window: {err}");
                    return;
                }
                *lock(&self.window) = None;
            }
            self.recreate_window();
            return;
        }
        let Some(native) = native else { return };
        match action {
            Some(Action::Show) => {
                native.set_visible(true);
                self.keep_in_sight(self.place_window());
                log::info!("overlay recovery: restored the window for a new scene");
            }
            Some(Action::Probe) => {
                let mut bus = lock(&self.bus);
                if let Some(event) = bus.recovery.probe_event() {
                    bus.publish(event);
                }
            }
            Some(Action::Hide | Action::Expire) => {
                native.set_visible(false);
                log::warn!("overlay recovery: hid the window natively after a missing frame");
            }
            Some(Action::Nudge) => {
                log::warn!("overlay recovery: nudging the WebView2 renderer");
                native.set_visible(false);
                native.set_visible(true);
                if let Err(err) = native.window.with_webview(|webview| {
                    if let Err(err) = unsafe { webview.controller().NotifyParentWindowPositionChanged() } {
                        log::warn!("overlay recovery: could not notify the renderer of its parent window: {err}");
                    }
                }) {
                    log::warn!("overlay recovery: could not reach the webview controller: {err}");
                }
                let mut bus = lock(&self.bus);
                if let Some(event) = bus.recovery.probe_event() {
                    bus.publish(event);
                }
            }
            Some(Action::Reload) => {
                log::warn!("overlay recovery: reloading the webview page");
                lock(&self.bus).subscribers.clear();
                if let Err(err) = native.window.reload() {
                    log::warn!("overlay recovery: reload failed: {err}");
                }
            }
            Some(Action::Recreate) | None => {}
        }
    }

    #[cfg(windows)]
    fn recreate_window(self: &Arc<Self>) {
        let overlay = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let deadline = Instant::now() + std::time::Duration::from_secs(2);
            while overlay
                .app
                .get_webview_window(crate::OVERLAY_WINDOW)
                .is_some()
            {
                if Instant::now() >= deadline {
                    log::warn!("overlay recovery: the old window did not close");
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            let native = match Self::create_window(&overlay.app, false) {
                Ok(native) => native,
                Err(err) => {
                    log::warn!("overlay recovery: could not recreate the window: {err}");
                    return;
                }
            };
            let owner = overlay.clone();
            if let Err(err) = overlay.app.run_on_main_thread(move || {
                *lock(&owner.window) = Some(native.clone());
                owner.place_window();
                if !lock(&owner.bus).recovery.native_hidden() {
                    native.set_visible(true);
                }
                log::info!("overlay recovery: recreated the window");
            }) {
                log::warn!("overlay recovery: could not install the replacement window: {err}");
            }
        });
    }

    pub fn avatar_changed(&self) {
        self.publish(OverlayEvent::Avatar);
    }

    pub fn cancel_key(&self, reset: bool) {
        self.publish(OverlayEvent::CancelKey { reset });
    }

    #[cfg(windows)]
    pub fn dismiss_caption(&self) -> bool {
        let mut bus = lock(&self.bus);
        if !bus.recovery.is_caption() {
            return false;
        }
        bus.publish_scene(OverlayEvent::Hide);
        true
    }

    pub fn apply_settings(&self, emblem_px: u32, subtitles: &str, language: &str) {
        self.emblem_px.store(emblem_px, Ordering::Relaxed);
        self.place_window();
        self.publish(OverlayEvent::Settings {
            px: emblem_px,
            subtitles: subtitles.to_owned(),
            language: language.to_owned(),
        });
    }

    fn publish(&self, event: OverlayEvent) {
        let question = match &event {
            OverlayEvent::Ask(_) => Some(true),
            OverlayEvent::Show { .. }
            | OverlayEvent::Mode { .. }
            | OverlayEvent::Say { .. }
            | OverlayEvent::Notice { .. }
            | OverlayEvent::Operate { .. }
            | OverlayEvent::Hide
            | OverlayEvent::Complete => Some(false),
            _ => None,
        };
        if let Some(question) = question
            && self.question_open.swap(question, Ordering::Relaxed) != question
        {
            self.place_and_keep_in_sight();
        }
        let native = self.current_window();
        let mut bus = lock(&self.bus);
        if let Some(native) = &native {
            match &event {
                OverlayEvent::Hide
                | OverlayEvent::Complete
                | OverlayEvent::Notice { .. }
                | OverlayEvent::Learned { .. }
                | OverlayEvent::Say { .. } => {
                    crate::webview_power::low_memory(&native.window, true)
                }
                OverlayEvent::Show { .. }
                | OverlayEvent::Mode { .. }
                | OverlayEvent::Ask(_)
                | OverlayEvent::Operate { .. } => {
                    crate::webview_power::low_memory(&native.window, false);
                }
                _ => {}
            }
        }
        let revision = takes_clicks(&event).and_then(|_| native.map(|native| native.mouse.clear()));
        bus.publish_scene(event);
        if let Some(revision) = revision {
            bus.publish(OverlayEvent::Mouse { revision });
        }
    }

    fn subscribe(&self, label: &str, channel: Channel<OverlayEvent>) {
        let mut bus = lock(&self.bus);
        #[cfg(windows)]
        if let Some(scene) = bus.recovery.replay(Instant::now()) {
            bus.backlog = scene.iter().cloned().collect();
        }
        bus.subscribe(label, channel);
        if let Some(mouse) = self.app.state::<mouse::Windows>().get(label) {
            bus.publish(OverlayEvent::Mouse {
                revision: mouse.clear(),
            });
        }
        #[cfg(windows)]
        if let Some(probe) = bus.recovery.probe_event() {
            bus.publish(probe);
        }
    }

    fn place_window(&self) -> Option<Placement> {
        match self.try_place_window() {
            Ok(placement) => Some(placement),
            Err(err) => {
                log::warn!("could not place the overlay window: {err}");
                None
            }
        }
    }

    fn try_place_window(&self) -> tauri::Result<Placement> {
        let monitor = self.app.primary_monitor()?.ok_or_else(|| {
            tauri::Error::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "there is no primary monitor",
            ))
        })?;
        let scale = monitor.scale_factor();
        let mut placement = placement(
            Rect::from(monitor.work_area()),
            self.emblem_px.load(Ordering::Relaxed),
            scale,
        );
        if self.question_open.load(Ordering::Relaxed) {
            placement = confirmation_placement(placement, scale);
        }
        let target = placement.window;
        let Some(native) = self.current_window() else {
            return Ok(placement);
        };
        let position = native.window.outer_position()?;
        let size = native.window.outer_size()?;
        if (!cfg!(target_os = "macos") || native.window.scale_factor()? == scale)
            && (position.x, position.y, size.width, size.height)
                == (target.x, target.y, target.w as u32, target.h as u32)
        {
            return Ok(placement);
        }
        set_bounds(&native.window, target, scale)?;
        apply_passive_style(&native.window);
        Ok(placement)
    }

    fn place_and_keep_in_sight(&self) {
        let app = self.app.clone();
        if let Err(err) = self.app.run_on_main_thread(move || {
            if let Some(overlay) = app.try_state::<Arc<Overlay>>() {
                overlay.keep_in_sight(overlay.place_window());
            }
        }) {
            log::warn!("could not schedule overlay placement: {err}");
        }
    }

    fn keep_in_sight(&self, placement: Option<Placement>) {
        self.last_sight_ms
            .store(self.elapsed_ms(), Ordering::Relaxed);
        #[cfg(windows)]
        if lock(&self.bus).recovery.native_hidden() {
            return;
        }
        let Some(native) = self.current_window() else {
            return;
        };
        if let Some(hwnd) = native.hwnd {
            #[cfg(windows)]
            sight::check(&native.window, hwnd, placement, native.visible.clone());
            #[cfg(not(windows))]
            sight::check(&native.window, hwnd, placement);
        }
        #[cfg(target_os = "macos")]
        crate::macos::window::keep_in_front(&native.window);
    }

    fn keep_in_sight_now_and_then(&self) {
        let now = self.elapsed_ms();
        let last = self.last_sight_ms.load(Ordering::Relaxed);
        if now.saturating_sub(last) >= SIGHT_EVERY_MS
            && self
                .last_sight_ms
                .compare_exchange(last, now, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
        {
            self.keep_in_sight(None);
        }
    }

    fn elapsed_ms(&self) -> u64 {
        u64::try_from(self.born.elapsed().as_millis()).unwrap_or(u64::MAX)
    }
}

#[cfg(windows)]
impl NativeWindow {
    fn set_visible(&self, visible: bool) {
        self.visible.store(visible, Ordering::Release);
        use windows::Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{SW_HIDE, SW_SHOWNOACTIVATE, ShowWindow},
        };
        if let Some(hwnd) = self.hwnd {
            unsafe {
                let _ = ShowWindow(
                    HWND(hwnd as *mut _),
                    if visible { SW_SHOWNOACTIVATE } else { SW_HIDE },
                );
            }
        }
    }
}

impl OverlayApi for Overlay {
    fn show(&self, mode: Mode) {
        self.place_and_keep_in_sight();
        self.publish(OverlayEvent::Show { mode, line: None });
    }

    fn greet(&self, line: &str) {
        self.place_and_keep_in_sight();
        self.publish(OverlayEvent::Show {
            mode: Mode::Listening,
            line: Some(line.to_owned()),
        });
    }

    fn set_mode(&self, mode: Mode) {
        self.place_and_keep_in_sight();
        self.publish(OverlayEvent::Mode {
            mode,
            quiet: false,
            lines: Vec::new(),
        });
    }

    fn think_quietly(&self, lines: &[&str]) {
        self.publish(OverlayEvent::Mode {
            mode: Mode::Thinking,
            quiet: true,
            lines: lines.iter().map(|&line| line.to_owned()).collect(),
        });
    }

    fn step(&self, text: &str, language: &str) {
        self.publish(OverlayEvent::Show {
            mode: Mode::Thinking,
            line: None,
        });
        self.publish(OverlayEvent::Mode {
            mode: Mode::Thinking,
            quiet: true,
            lines: Vec::new(),
        });
        self.publish(OverlayEvent::Step {
            text: text.to_owned(),
            language: language.to_owned(),
        });
    }

    fn level(&self, value: f32) {
        self.keep_in_sight_now_and_then();
        self.publish(OverlayEvent::Level { value });
    }

    fn notice(&self, text: &str) {
        self.publish(OverlayEvent::Notice {
            text: text.to_owned(),
        });
    }

    fn learned_notice(&self, text: &str) {
        self.publish(OverlayEvent::Learned {
            text: text.to_owned(),
        });
    }

    fn learned_batch(&self, _text: &str, words: &[String], undo: Option<&str>, language: &str) {
        crate::learned::publish(&self.app, words, undo, language);
    }

    fn say(&self, prefix: &str, text: &str) {
        self.keep_in_sight_now_and_then();
        self.publish(OverlayEvent::Say {
            prefix: prefix.to_owned(),
            text: text.to_owned(),
        });
    }

    fn ask(&self, prompt: &AskPrompt) {
        self.keep_in_sight_now_and_then();
        self.publish(OverlayEvent::Ask(prompt.clone()));
    }

    fn operate(&self, line: &str) {
        self.publish(OverlayEvent::Operate {
            line: line.to_owned(),
        });
    }

    fn hide(&self) {
        self.publish(OverlayEvent::Hide);
    }

    fn complete(&self) {
        self.publish(OverlayEvent::Complete);
    }

    fn progress(&self, progress: Progress) {
        self.place_and_keep_in_sight();
        self.publish(OverlayEvent::Progress(progress));
    }
}

#[tauri::command]
pub fn overlay_subscribe(
    app: AppHandle,
    webview: Webview,
    channel: Channel<OverlayEvent>,
) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), crate::OVERLAY_WINDOW)?;
    let Some(overlay) = app.try_state::<Arc<Overlay>>() else {
        log::warn!(
            "overlay: the page \"{}\" subscribed before the overlay was running",
            webview.label()
        );
        return Err("the overlay is not running".into());
    };
    overlay.subscribe(webview.label(), channel);
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Confirmation {
    pub id: String,
    pub approved: bool,
    pub in_app: bool,
    pub always: bool,
    pub drafts: Option<Vec<serde_json::Value>>,
    pub groups: Option<Vec<serde_json::Value>>,
}

pub struct ConfirmSender(pub UnboundedSender<Confirmation>);

#[tauri::command]
pub fn overlay_cancel(app: AppHandle, webview: Webview) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), crate::OVERLAY_WINDOW)?;
    let hotkeys = app
        .try_state::<Arc<crate::hotkey::HotkeyService>>()
        .ok_or("the hotkey service is not running")?;
    hotkeys.window_hotkey(crate::hotkey::WindowHotkey::Cancel)
}

#[tauri::command]
pub fn overlay_confirm(
    app: AppHandle,
    webview: Webview,
    id: String,
    approved: bool,
    always: Option<bool>,
) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), crate::OVERLAY_WINDOW)?;
    let Some(answers) = app.try_state::<ConfirmSender>() else {
        return Err("nothing is listening to the overlay's answers".into());
    };
    answers
        .0
        .send(Confirmation {
            id,
            approved,
            in_app: false,
            always: approved && always == Some(true),
            drafts: None,
            groups: None,
        })
        .map_err(|_| "nothing is listening to the overlay's answers".to_owned())
}

const PAGE_LOG_MAX: usize = 2000;

#[tauri::command]
pub fn overlay_log(webview: Webview, level: String, message: String) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), crate::OVERLAY_WINDOW)?;
    let label = webview.label();
    let message = page_message(&message);
    match page_log_level(&level) {
        log::Level::Info => log::info!("overlay page \"{label}\": {message}"),
        log::Level::Debug => log::debug!("overlay page \"{label}\": {message}"),
        _ => log::warn!("overlay page \"{label}\": {message}"),
    }
    Ok(())
}

#[tauri::command]
pub fn overlay_frame(
    app: AppHandle,
    webview: Webview,
    id: u64,
    hidden: bool,
) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), crate::OVERLAY_WINDOW)?;
    #[cfg(windows)]
    if let Some(overlay) = app.try_state::<Arc<Overlay>>()
        && lock(&overlay.bus).recovery.frame(id, hidden)
    {
        log::info!("overlay recovery: animation frames resumed");
    }
    #[cfg(not(windows))]
    let _ = (app, id, hidden);
    Ok(())
}

fn page_log_level(level: &str) -> log::Level {
    match level {
        "info" => log::Level::Info,
        "debug" => log::Level::Debug,
        _ => log::Level::Warn,
    }
}

fn page_message(message: &str) -> String {
    let mut out: String = message
        .chars()
        .take(PAGE_LOG_MAX)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    if message.chars().count() > PAGE_LOG_MAX {
        out.push('\u{2026}');
    }
    out
}

#[cfg(windows)]
fn passive_ex_style(style: isize) -> isize {
    use windows::Win32::UI::WindowsAndMessaging::{
        WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    (style | WS_EX_TOOLWINDOW.0 as isize | WS_EX_NOACTIVATE.0 as isize)
        & !(WS_EX_APPWINDOW.0 as isize)
}

#[cfg(windows)]
pub(crate) fn apply_passive_style(window: &WebviewWindow) {
    use windows::Win32::Foundation::HWND;

    let hwnd = match window.hwnd() {
        Ok(hwnd) => hwnd.0 as isize,
        Err(err) => {
            log::warn!("no window handle for the overlay, it may show in Alt+Tab: {err}");
            return;
        }
    };
    let change = window.run_on_main_thread(move || unsafe {
        restore_passive_style(HWND(hwnd as *mut _));
        frame::keep_bare(HWND(hwnd as *mut _));
    });
    if let Err(err) = change {
        log::warn!("could not keep the overlay out of Alt+Tab and out of focus: {err}");
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn apply_passive_style(window: &WebviewWindow) {
    crate::macos::window::make_passive(window);
}

#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) fn apply_passive_style(_window: &WebviewWindow) {}

#[cfg(windows)]
unsafe fn restore_passive_style(hwnd: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetWindowLongPtrW, SetWindowLongPtrW,
    };

    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let wanted = passive_ex_style(style);
        if wanted == style {
            return false;
        }
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, wanted);
    }
    true
}

#[cfg(windows)]
fn native_handle(window: &WebviewWindow) -> Option<isize> {
    match window.hwnd() {
        Ok(hwnd) => Some(hwnd.0 as isize),
        Err(err) => {
            log::warn!(
                "no window handle for the overlay, so it is not checked when it shows: {err}"
            );
            None
        }
    }
}

#[cfg(not(windows))]
fn native_handle(_window: &WebviewWindow) -> Option<isize> {
    None
}

#[cfg(windows)]
fn hresult(err: &windows::core::Error) -> String {
    format!("0x{:08X}", err.code().0 as u32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::InvokeResponseBody;

    #[test]
    fn only_the_overlay_page_hears_the_overlay_writes_to_its_log_and_answers_its_questions() {
        let source = include_str!("overlay.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        for name in [
            "overlay_subscribe",
            "overlay_frame",
            "overlay_log",
            "overlay_confirm",
            "overlay_cancel",
        ] {
            let command = production
                .split("#[tauri::command]")
                .find(|command| command.contains(&format!("pub fn {name}(")))
                .unwrap();
            let body = command.split("\n}\n").next().unwrap();
            assert!(
                body.contains("ensure_caller(webview.label(), crate::OVERLAY_WINDOW)"),
                "{name} does not check who calls it"
            );
            let first = body
                .split("-> Result<(), String> {")
                .nth(1)
                .unwrap()
                .trim_start();
            assert!(
                first.starts_with("crate::commands::ensure_caller("),
                "{name}: the check must come first"
            );
        }
    }

    #[test]
    fn every_command_of_the_overlay_is_known_to_this_list() {
        let source = include_str!("overlay.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let mut commands: Vec<&str> = production
            .split("#[tauri::command]")
            .skip(1)
            .map(|command| {
                command
                    .split("pub fn ")
                    .nth(1)
                    .and_then(|rest| rest.split('(').next())
                    .unwrap()
            })
            .collect();
        commands.sort_unstable();
        assert_eq!(
            commands,
            [
                "overlay_cancel",
                "overlay_confirm",
                "overlay_frame",
                "overlay_log",
                "overlay_subscribe"
            ]
        );
    }

    #[test]
    fn emblem_sits_18px_from_the_right_and_12px_above_the_taskbar() {
        for (scale, e) in [(1.0, 150u32), (1.5, 194u32)] {
            let work = Rect {
                x: 0,
                y: 0,
                w: 2560,
                h: 1392,
            };
            let r = place(work, e, scale);
            let c = (1.3 * e as f64).round() * scale;
            let center_x = (r.x + r.w) as f64 - c / 2.0;
            let center_y = (r.y + r.h) as f64 - c / 2.0;
            let radius = e as f64 * scale / 2.0;
            assert!(((work.x + work.w) as f64 - center_x - radius - 18.0 * scale).abs() <= 1.0);
            assert!(((work.y + work.h) as f64 - center_y - radius - 12.0 * scale).abs() <= 1.0);
            assert_eq!(r.w, (540.0 * scale).round() as i32);
        }
    }

    #[test]
    fn window_is_the_canvas_plus_40px_tall() {
        for (scale, e, canvas) in [(1.0, 120u32, 156.0), (1.0, 150, 195.0), (1.25, 194, 252.0)] {
            let r = place(
                Rect {
                    x: 0,
                    y: 0,
                    w: 1920,
                    h: 1032,
                },
                e,
                scale,
            );
            assert_eq!(
                r.h,
                ((canvas + 40.0) * scale).round() as i32,
                "emblem {e} at {scale}"
            );
        }
    }

    #[test]
    fn a_confirmation_expands_reading_room_without_moving_the_emblem() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            for emblem in [120, 150, 194] {
                let base = placement(
                    Rect {
                        x: 0,
                        y: 0,
                        w: 1920,
                        h: 1032,
                    },
                    emblem,
                    scale,
                );
                let card = confirmation_placement(base, scale);
                assert_eq!(card.window.y + card.window.h, base.window.y + base.window.h);
                assert_eq!(card.window.x, base.window.x);
                assert_eq!(card.canvas, base.canvas);
                assert!(
                    card.window.h
                        >= ((f64::from(emblem) * CANVAS_RATIO + CONFIRMATION_ROOM) * scale).floor()
                            as i32
                            - 1
                );
            }
        }
    }

    #[test]
    fn placement_follows_the_work_area() {
        let at_zero = place(
            Rect {
                x: 0,
                y: 0,
                w: 1920,
                h: 1032,
            },
            150,
            1.0,
        );
        let moved = place(
            Rect {
                x: 100,
                y: 40,
                w: 1920,
                h: 1032,
            },
            150,
            1.0,
        );
        assert_eq!((moved.x - at_zero.x, moved.y - at_zero.y), (100, 40));
        assert_eq!((moved.w, moved.h), (at_zero.w, at_zero.h));
    }

    #[test]
    fn a_taller_taskbar_moves_the_emblem_up() {
        let thin = place(
            Rect {
                x: 0,
                y: 0,
                w: 1920,
                h: 1040,
            },
            150,
            1.0,
        );
        let thick = place(
            Rect {
                x: 0,
                y: 0,
                w: 1920,
                h: 1000,
            },
            150,
            1.0,
        );
        assert_eq!(thin.y - thick.y, 40);
        assert_eq!(thin.x, thick.x);
    }

    #[test]
    fn the_placement_says_where_the_canvas_is_in_the_window() {
        let work = Rect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1032,
        };
        for (scale, e, canvas) in [(1.0, 150u32, 195), (1.25, 194, 315), (1.5, 120, 234)] {
            let placement = placement(work, e, scale);
            assert_eq!(placement.work, work);
            assert_eq!(placement.window, place(work, e, scale));
            assert_eq!(placement.canvas, canvas, "emblem {e} at {scale}");
            assert!((placement.window.h - placement.canvas - (40.0 * scale) as i32).abs() <= 1);
        }
    }

    #[test]
    fn a_window_last_on_another_mac_screen_still_gets_this_screens_size_and_place() {
        let work = Rect {
            x: 0,
            y: 25,
            w: 1920,
            h: 1055,
        };
        for (screen, last_on) in [(1.0, 2.0), (2.0, 1.0), (2.0, 2.0)] {
            let target = place(work, 120, screen);
            let (size, position) = bounds(target, screen, true);
            let size = size.to_logical::<f64>(last_on);
            let position = position.to_logical::<f64>(last_on);
            assert_eq!(
                (position.x, position.y, size.width, size.height),
                (
                    f64::from(target.x) / screen,
                    f64::from(target.y) / screen,
                    f64::from(target.w) / screen,
                    f64::from(target.h) / screen,
                ),
                "a {screen}x screen, last on a {last_on}x one"
            );
        }
        let target = place(work, 120, 1.5);
        let (size, position) = bounds(target, 1.5, false);
        assert_eq!(
            (position, size),
            (
                Position::Physical(PhysicalPosition::new(target.x, target.y)),
                Size::Physical(PhysicalSize::new(target.w as u32, target.h as u32)),
            )
        );
    }

    #[test]
    fn overlay_api_can_be_held_as_a_trait_object() {
        fn assert_usable(_: Option<Arc<dyn OverlayApi>>) {}
        fn assert_implemented<T: OverlayApi>() {}
        assert_usable(None);
        assert_implemented::<Overlay>();
    }

    #[test]
    fn work_area_from_tauri_keeps_position_and_size() {
        let work = tauri::PhysicalRect {
            position: tauri::PhysicalPosition::new(-1920, 10),
            size: tauri::PhysicalSize::new(1920u32, 1040u32),
        };
        assert_eq!(
            Rect::from(&work),
            Rect {
                x: -1920,
                y: 10,
                w: 1920,
                h: 1040
            }
        );
    }

    #[test]
    fn events_have_the_shape_the_page_expects() {
        let json = |e: OverlayEvent| serde_json::to_string(&e).unwrap();
        assert_eq!(
            json(OverlayEvent::Show {
                mode: Mode::Listening,
                line: None
            }),
            r#"{"type":"show","mode":"listening"}"#
        );
        assert_eq!(
            json(OverlayEvent::Show {
                mode: Mode::Listening,
                line: Some("《告。請下達指示。》".into())
            }),
            r#"{"type":"show","mode":"listening","line":"《告。請下達指示。》"}"#
        );
        assert_eq!(
            json(OverlayEvent::Mode {
                mode: Mode::Thinking,
                quiet: false,
                lines: Vec::new(),
            }),
            r#"{"type":"mode","mode":"thinking"}"#
        );

        assert_eq!(
            json(OverlayEvent::Mode {
                mode: Mode::Thinking,
                quiet: true,
                lines: Vec::new(),
            }),
            r#"{"type":"mode","mode":"thinking","quiet":true}"#
        );
        assert_eq!(
            json(OverlayEvent::Mode {
                mode: Mode::Thinking,
                quiet: true,
                lines: vec!["《告。解析中……》".into(), "《告。並列演算中……》".into()],
            }),
            r#"{"type":"mode","mode":"thinking","quiet":true,"lines":["《告。解析中……》","《告。並列演算中……》"]}"#
        );
        assert_eq!(
            json(OverlayEvent::Level { value: 0.5 }),
            r#"{"type":"level","value":0.5}"#
        );
        assert_eq!(
            json(OverlayEvent::Notice {
                text: "《了。》".into()
            }),
            r#"{"type":"notice","text":"《了。》"}"#
        );
        assert_eq!(json(OverlayEvent::Hide), r#"{"type":"hide"}"#);
        assert_eq!(json(OverlayEvent::Complete), r#"{"type":"complete"}"#);
        assert_eq!(
            json(OverlayEvent::Learned {
                text: "《了。「手機」已加入詞典。》".into()
            }),
            r#"{"type":"learned","text":"《了。「手機」已加入詞典。》"}"#
        );
        assert_eq!(
            json(OverlayEvent::Progress(Progress {
                stage: Stage::Transcribing,
                done: 1,
                total: 3,
                audio_seconds: 4.5,
            })),
            r#"{"type":"progress","stage":"transcribing","done":1,"total":3,"audio_seconds":4.5}"#
        );
        assert_eq!(
            json(OverlayEvent::Progress(Progress {
                stage: Stage::Cleaning,
                ..Progress::DONE
            })),
            r#"{"type":"progress","stage":"cleaning","done":0,"total":0,"audio_seconds":0.0}"#
        );
        assert_eq!(
            json(OverlayEvent::Progress(Progress::DONE)),
            r#"{"type":"progress","stage":"done","done":0,"total":0,"audio_seconds":0.0}"#
        );
        assert_eq!(
            json(OverlayEvent::Settings {
                px: 150,
                subtitles: "on".into(),
                language: "zh-TW".into()
            }),
            r#"{"type":"settings","px":150,"subtitles":"on","language":"zh-TW"}"#
        );
    }

    fn prompt(tier: Tier) -> AskPrompt {
        AskPrompt {
            member_id: None,
            conversation_id: None,
            always: None,
            drafts: None,
            groups: None,
            id: "c-7".into(),
            tier,
            prefix: "問".into(),
            text: "要把這段話複製到剪貼簿嗎？".into(),
            yes: "是".into(),
            no: "否".into(),
            timeout_ms: 30_000,
        }
    }

    #[test]
    fn say_and_ask_have_the_shape_the_page_expects() {
        let json = |e: OverlayEvent| serde_json::to_string(&e).unwrap();
        assert_eq!(
            json(OverlayEvent::Say {
                prefix: "答".into(),
                text: "台北現在二十四度，多雲。".into()
            }),
            r#"{"type":"say","prefix":"答","text":"台北現在二十四度，多雲。"}"#
        );
        assert_eq!(
            json(OverlayEvent::Ask(prompt(Tier::T2))),
            concat!(
                r#"{"type":"ask","id":"c-7","tier":"T2","prefix":"問","#,
                r#""text":"要把這段話複製到剪貼簿嗎？","yes":"是","no":"否","timeout_ms":30000}"#
            )
        );
        assert_eq!(
            serde_json::to_value(OverlayEvent::Ask(prompt(Tier::T3))).unwrap()["tier"],
            "T3"
        );
    }

    #[test]
    fn the_tier_the_core_names_is_kept_and_anything_else_is_the_careful_one() {
        assert_eq!(Tier::parse("T2"), Tier::T2);
        assert_eq!(Tier::parse("T3"), Tier::T3);
        for odd in ["", "T1", "T4", "t2", "T2 ", "high"] {
            assert_eq!(Tier::parse(odd), Tier::T3, "{odd:?}");
        }
    }

    #[test]
    fn scene_events_never_enable_the_mouse_before_controls_are_measured() {
        let ask = OverlayEvent::Ask(prompt(Tier::T2));
        assert_eq!(takes_clicks(&ask), Some(false));
        assert_eq!(
            takes_clicks(&OverlayEvent::Show {
                mode: Mode::Listening,
                line: None
            }),
            Some(false)
        );
        assert_eq!(
            takes_clicks(&OverlayEvent::Mode {
                mode: Mode::Thinking,
                quiet: false,
                lines: Vec::new()
            }),
            Some(false)
        );
        for ends in [
            OverlayEvent::Say {
                prefix: "答".into(),
                text: String::new(),
            },
            notice(1),
            OverlayEvent::Complete,
            OverlayEvent::Hide,
        ] {
            assert_eq!(takes_clicks(&ends), Some(false), "{ends:?}");
        }
        for neutral in [
            OverlayEvent::CancelKey { reset: true },
            OverlayEvent::Level { value: 0.5 },
            OverlayEvent::Progress(Progress::DONE),
            OverlayEvent::Learned {
                text: String::new(),
            },
            OverlayEvent::Settings {
                px: 150,
                subtitles: "on".into(),
                language: "zh-TW".into(),
            },
        ] {
            assert_eq!(takes_clicks(&neutral), None, "{neutral:?}");
        }
    }

    #[test]
    fn a_question_that_nobody_answers_is_over_with_the_next_thing_shown() {
        let replay = |events: &[OverlayEvent]| {
            let mut takes = false;
            let mut seen = Vec::new();
            for event in events {
                if let Some(on) = takes_clicks(event) {
                    takes = on;
                }
                seen.push(takes);
            }
            seen
        };
        let listening = OverlayEvent::Show {
            mode: Mode::Listening,
            line: None,
        };
        let thinking = OverlayEvent::Mode {
            mode: Mode::Thinking,
            quiet: false,
            lines: Vec::new(),
        };
        let ask = OverlayEvent::Ask(prompt(Tier::T3));
        let say = OverlayEvent::Say {
            prefix: "了".into(),
            text: "好了".into(),
        };
        let level = OverlayEvent::Level { value: 0.2 };
        assert_eq!(
            replay(&[listening, thinking, ask.clone(), level.clone(), say.clone()]),
            [false, false, false, false, false]
        );
        assert_eq!(
            replay(&[ask, level, OverlayEvent::Hide]),
            [false, false, false]
        );
    }

    #[test]
    fn the_overlay_window_is_built_to_never_take_focus() {
        let source = include_str!("overlay.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let build = production
            .split("WebviewWindowBuilder::new(")
            .nth(1)
            .and_then(|rest| rest.split(".build()").next())
            .unwrap();
        assert!(build.contains(".focusable(false)"));
        assert!(build.contains(".focused(false)"));
    }

    #[test]
    fn the_window_is_kept_in_sight_when_the_emblem_appears_thinks_and_counts() {
        let source = include_str!("overlay.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let api = production
            .split("impl OverlayApi for Overlay {")
            .nth(1)
            .unwrap();
        for method in ["fn show(", "fn greet(", "fn set_mode(", "fn progress("] {
            let body = api
                .split(method)
                .nth(1)
                .and_then(|rest| rest.split("\n    }\n").next())
                .unwrap();
            assert!(
                body.contains("self.place_and_keep_in_sight()"),
                "{method} must place the window and keep it in sight"
            );
        }
    }

    #[test]
    fn every_passive_window_is_kept_bare_after_each_style_change() {
        let source = include_str!("overlay.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let apply = production
            .split("pub(crate) fn apply_passive_style(window: &WebviewWindow) {")
            .nth(1)
            .and_then(|rest| rest.split("\n}\n").next())
            .unwrap();
        assert!(apply.contains("frame::keep_bare("));
        let mouse = include_str!("overlay/mouse.rs").replace("\r\n", "\n");
        let mouse = mouse.split_once("#[cfg(test)]").unwrap().0;
        let (_, clicks) = mouse.split_once("fn set_clicks(").unwrap();
        let (windows, other) = clicks.split_once("#[cfg(not(windows))]").unwrap();
        assert!(windows.contains("set_window_clicks("));
        assert!(mouse.contains("SetWindowLongPtrW(hwnd, GWL_EXSTYLE,"));
        assert!(!mouse.contains("GWL_STYLE"));
        let fallback = other.split_once(';').unwrap().0;
        assert!(fallback.contains("set_ignore_cursor_events(!on)"));
        assert!(fallback.contains("apply_passive_style(&window)"));
        let learned = include_str!("learned.rs").replace("\r\n", "\n");
        let start = learned.split("pub fn start(").nth(1).unwrap();
        let start = start.split("\npub fn ").next().unwrap();
        assert!(start.contains(".decorations(false)"));
        assert!(
            start.find(".build()?").unwrap()
                < start
                    .find("crate::overlay::apply_passive_style(&window)")
                    .unwrap(),
            "the pill's window is made bare right after it is built"
        );
        let layout = learned.split("pub fn learned_layout(").nth(1).unwrap();
        let layout = layout.split("\n}\n").next().unwrap();
        assert!(
            layout.find("set_bounds(").unwrap()
                < layout
                    .find("crate::overlay::apply_passive_style(&window)")
                    .unwrap(),
            "a resize rebuilds the style, so the window is made bare again after it"
        );
    }

    #[cfg(windows)]
    #[test]
    fn the_style_of_the_window_is_never_activated_and_out_of_alt_tab() {
        use windows::Win32::UI::WindowsAndMessaging::{
            WS_EX_ACCEPTFILES, WS_EX_APPWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
            WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_EX_WINDOWEDGE,
        };

        let has = |style: isize, flag: windows::Win32::UI::WindowsAndMessaging::WINDOW_EX_STYLE| {
            style & flag.0 as isize != 0
        };
        let base = (WS_EX_WINDOWEDGE.0 | WS_EX_ACCEPTFILES.0 | WS_EX_TOPMOST.0) as isize;
        for mouse in [(WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0) as isize, 0] {
            for tao in [
                base | mouse | WS_EX_APPWINDOW.0 as isize,
                base | mouse | WS_EX_NOACTIVATE.0 as isize,
                base | mouse,
            ] {
                let fixed = passive_ex_style(tao);
                assert!(has(fixed, WS_EX_NOACTIVATE), "{tao:#x}");
                assert!(has(fixed, WS_EX_TOOLWINDOW), "{tao:#x}");
                assert!(!has(fixed, WS_EX_APPWINDOW), "{tao:#x}");
                let touched =
                    (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0 | WS_EX_APPWINDOW.0) as isize;
                assert_eq!(fixed & !touched, tao & !touched, "{tao:#x}");
                assert_eq!(passive_ex_style(fixed), fixed, "it is done once");
            }
        }
    }

    fn page() -> (Channel<OverlayEvent>, Arc<Mutex<Vec<String>>>) {
        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = received.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                sink.lock().unwrap().push(json);
            }
            Ok(())
        });
        (channel, received)
    }

    fn received(got: &Arc<Mutex<Vec<String>>>) -> Vec<String> {
        got.lock().unwrap().clone()
    }

    fn notice(n: usize) -> OverlayEvent {
        OverlayEvent::Notice {
            text: n.to_string(),
        }
    }

    const SETTINGS_150_ON: &str =
        r#"{"type":"settings","px":150,"subtitles":"on","language":"zh-TW"}"#;

    #[test]
    fn a_new_page_gets_the_settings_first() {
        let mut bus = Bus::new(150, "off", "ja");
        let (channel, got) = page();
        bus.subscribe("overlay", channel);
        assert_eq!(
            received(&got),
            [r#"{"type":"settings","px":150,"subtitles":"off","language":"ja"}"#]
        );
    }

    #[test]
    fn only_the_latest_settings_reach_a_page_that_loads_late() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        bus.publish(OverlayEvent::Settings {
            px: 194,
            subtitles: "off".into(),
            language: "en".into(),
        });
        let (channel, got) = page();
        bus.subscribe("overlay", channel);
        assert_eq!(
            received(&got),
            [r#"{"type":"settings","px":194,"subtitles":"off","language":"en"}"#]
        );
    }

    #[test]
    fn events_from_before_the_page_loaded_arrive_in_order_after_the_settings() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        bus.publish(OverlayEvent::Show {
            mode: Mode::Listening,
            line: None,
        });
        bus.publish(OverlayEvent::Level { value: 0.3 });
        bus.publish(OverlayEvent::Progress(Progress::DONE));
        bus.publish(OverlayEvent::Notice { text: "了".into() });
        let (channel, got) = page();
        bus.subscribe("overlay", channel);
        assert_eq!(
            received(&got),
            [
                SETTINGS_150_ON,
                r#"{"type":"show","mode":"listening"}"#,
                r#"{"type":"notice","text":"了"}"#,
            ]
        );
    }

    #[test]
    fn the_backlog_is_delivered_once() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        bus.publish(notice(1));
        let (first, got_first) = page();
        bus.subscribe("overlay", first);
        let (second, got_second) = page();
        bus.subscribe("other", second);
        assert_eq!(received(&got_first).len(), 2);
        assert_eq!(received(&got_second), [SETTINGS_150_ON]);
    }

    #[test]
    fn the_backlog_keeps_the_newest_events() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        for n in 0..BACKLOG_MAX + 5 {
            bus.publish(notice(n));
        }
        let (channel, got) = page();
        bus.subscribe("overlay", channel);
        let got = received(&got);
        assert_eq!(got.len(), 1 + BACKLOG_MAX);
        assert_eq!(got[1], r#"{"type":"notice","text":"5"}"#);
        assert_eq!(
            got.last().unwrap(),
            &format!(r#"{{"type":"notice","text":"{}"}}"#, BACKLOG_MAX + 4)
        );
    }

    #[test]
    fn events_reach_every_page_in_order() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        let (a, got_a) = page();
        let (b, got_b) = page();
        bus.subscribe("a", a);
        bus.subscribe("b", b);
        bus.publish(OverlayEvent::Show {
            mode: Mode::Listening,
            line: None,
        });
        bus.publish(OverlayEvent::Level { value: 1.0 });
        bus.publish(OverlayEvent::Hide);
        let expected = [
            SETTINGS_150_ON,
            r#"{"type":"show","mode":"listening"}"#,
            r#"{"type":"level","value":1.0}"#,
            r#"{"type":"hide"}"#,
        ];
        assert_eq!(received(&got_a), expected);
        assert_eq!(received(&got_b), expected);
    }

    #[test]
    fn a_page_that_subscribes_again_replaces_its_old_channel() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        let (old, got_old) = page();
        bus.subscribe("overlay", old);
        let (new, got_new) = page();
        bus.subscribe("overlay", new);
        bus.publish(OverlayEvent::Hide);
        assert_eq!(bus.subscribers.len(), 1);
        assert_eq!(received(&got_old), [SETTINGS_150_ON]);
        assert_eq!(received(&got_new), [SETTINGS_150_ON, r#"{"type":"hide"}"#]);
    }

    #[test]
    fn a_page_that_is_gone_is_dropped_and_the_others_still_hear() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        let gone = Channel::new(|_| Err(tauri::Error::WebviewNotFound));
        let (alive, got) = page();
        bus.subscribers.push(("gone".into(), gone));
        bus.subscribe("alive", alive);
        bus.publish(OverlayEvent::Hide);
        assert_eq!(bus.subscribers.len(), 1);
        assert_eq!(bus.subscribers[0].0, "alive");
        assert_eq!(received(&got), [SETTINGS_150_ON, r#"{"type":"hide"}"#]);
    }

    #[test]
    fn page_messages_are_logged_at_their_level_and_errors_as_warnings() {
        assert_eq!(page_log_level("info"), log::Level::Info);
        assert_eq!(page_log_level("debug"), log::Level::Debug);
        assert_eq!(page_log_level("warn"), log::Level::Warn);
        assert_eq!(page_log_level("error"), log::Level::Warn);
        assert_eq!(page_log_level("whatever"), log::Level::Warn);
    }

    #[test]
    fn page_messages_are_one_line_and_cut_when_long() {
        assert_eq!(page_message("a\nb\tc"), "a b c");
        let long = "x".repeat(PAGE_LOG_MAX + 10);
        let cut = page_message(&long);
        assert_eq!(cut.chars().count(), PAGE_LOG_MAX + 1);
        assert!(cut.ends_with('\u{2026}'));
        assert_eq!(
            page_message(&"x".repeat(PAGE_LOG_MAX)).chars().count(),
            PAGE_LOG_MAX
        );
    }

    #[test]
    fn waiting_without_a_page_is_warned_about_once_until_a_page_subscribes() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        bus.publish(OverlayEvent::Level { value: 0.2 });
        bus.publish(OverlayEvent::Settings {
            px: 150,
            subtitles: "on".into(),
            language: "zh-TW".into(),
        });
        assert!(!bus.backlog_warned);
        bus.publish(OverlayEvent::Show {
            mode: Mode::Listening,
            line: None,
        });
        assert!(bus.backlog_warned);
        bus.publish(OverlayEvent::Hide);
        assert!(bus.backlog_warned);
        let (channel, _got) = page();
        bus.subscribe("overlay", channel);
        assert!(
            !bus.backlog_warned,
            "a page that comes and goes is worth a new warning"
        );
    }

    #[test]
    fn every_event_has_its_kind_for_the_log() {
        let events = [
            OverlayEvent::Show {
                mode: Mode::Listening,
                line: None,
            },
            OverlayEvent::Mode {
                mode: Mode::Thinking,
                quiet: false,
                lines: Vec::new(),
            },
            OverlayEvent::Level { value: 0.0 },
            OverlayEvent::Progress(Progress::DONE),
            notice(0),
            OverlayEvent::Learned {
                text: String::new(),
            },
            OverlayEvent::Say {
                prefix: "答".into(),
                text: String::new(),
            },
            OverlayEvent::Ask(prompt(Tier::T2)),
            OverlayEvent::Complete,
            OverlayEvent::Hide,
            OverlayEvent::Settings {
                px: 150,
                subtitles: "on".into(),
                language: "zh-TW".into(),
            },
        ];
        for event in events {
            let json = serde_json::to_value(&event).unwrap();
            assert_eq!(json["type"], event.kind());
        }
    }

    #[test]
    fn an_answer_and_a_question_from_before_the_page_loaded_wait_for_it() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        bus.publish(OverlayEvent::Say {
            prefix: "答".into(),
            text: "好".into(),
        });
        bus.publish(OverlayEvent::Ask(prompt(Tier::T2)));
        let (channel, got) = page();
        bus.subscribe("overlay", channel);
        let got = received(&got);
        assert_eq!(got.len(), 3);
        assert_eq!(got[0], SETTINGS_150_ON);
        assert_eq!(got[1], r#"{"type":"say","prefix":"答","text":"好"}"#);
        assert!(
            got[2].starts_with(r#"{"type":"ask","id":"c-7""#),
            "{}",
            got[2]
        );
    }

    #[test]
    fn the_window_on_a_1920x1080_screen_overhangs_only_by_the_transparent_margin() {
        let work = Rect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1032,
        };
        let r = place(work, 150, 1.0);
        assert_eq!((r.x, r.y, r.x + r.w, r.y + r.h), (1385, 808, 1925, 1043));
        let center = (f64::from(r.x + r.w) - 97.5, f64::from(r.y + r.h) - 97.5);
        assert!(center.0 + 75.0 <= 1920.0 - 17.0);
        assert!(center.1 + 75.0 <= 1032.0 - 11.0);
        assert!(center.0 - 75.0 >= 0.0 && center.1 - 75.0 >= 0.0);
    }

    #[test]
    fn events_after_the_last_page_is_gone_wait_for_the_next_one() {
        let mut bus = Bus::new(150, "on", "zh-TW");
        let gone = Channel::new(|_| Err(tauri::Error::WebviewNotFound));
        bus.subscribers.push(("gone".into(), gone));
        bus.publish(OverlayEvent::Hide);
        bus.publish(notice(7));
        let (channel, got) = page();
        bus.subscribe("overlay", channel);
        assert_eq!(
            received(&got),
            [SETTINGS_150_ON, r#"{"type":"notice","text":"7"}"#]
        );
    }
}
