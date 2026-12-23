#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::{Deserialize, Serialize};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Webview, ipc::Channel};

const LABEL: &str = "permission-guide";
const POLL: Duration = Duration::from_millis(250);
const LIFETIME: Duration = Duration::from_secs(10 * 60);
const LAUNCH: Duration = Duration::from_secs(15);
const GAP: f64 = 8.0;
const INSET: f64 = 16.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pane {
    Accessibility,
}

impl Pane {
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "accessibility" => Some(Self::Accessibility),
            _ => None,
        }
    }

    pub fn link(self) -> &'static str {
        match self {
            Self::Accessibility => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
            }
        }
    }

    #[cfg(target_os = "macos")]
    fn allowed(self) -> bool {
        match self {
            Self::Accessibility => crate::macos::permissions::accessibility(false),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Needed {
    pub list: String,
    pub full: Option<String>,
    pub asks: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Shown {
    revision: u64,
    name: String,
    full: Option<String>,
    language: String,
    theme: String,
}

struct Guide {
    shown: Shown,
    pane: Pane,
    since: Instant,
    size: Option<(f64, f64)>,
    placed: Option<(f64, f64)>,
    tile: Option<Rect>,
}

struct State {
    guide: Option<Guide>,
    channel: Option<Channel<Shown>>,
    revision: u64,
    watching: bool,
}

static STATE: Mutex<State> = Mutex::new(State {
    guide: None,
    channel: None,
    revision: 0,
    watching: false,
});

fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Present {
    window: Option<Rect>,
    sheet: bool,
    in_front: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Seen {
    allowed: bool,
    elapsed: Duration,
    settings: Option<Present>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Step {
    Finish,
    Hide,
    Place { x: f64, y: f64 },
}

fn step(seen: &Seen, size: Option<(f64, f64)>, works: &[Rect]) -> Step {
    if seen.allowed || seen.elapsed >= LIFETIME {
        return Step::Finish;
    }
    let Some(settings) = seen.settings else {
        return if seen.elapsed >= LAUNCH {
            Step::Finish
        } else {
            Step::Hide
        };
    };
    let place = match (settings.window, size) {
        (Some(window), Some(size)) if settings.in_front && settings.sheet => {
            beside(window, works, size)
        }
        (Some(window), Some(size)) if settings.in_front => Some(place(window, works, size)),
        _ => None,
    };
    place.map_or(Step::Hide, |(x, y)| Step::Place { x, y })
}

fn work_area(window: Rect, works: &[Rect], height: f64) -> Rect {
    let (cx, cy) = (
        window.x + window.width / 2.0,
        window.y + window.height / 2.0,
    );
    works
        .iter()
        .find(|work| work.contains(cx, cy))
        .or_else(|| works.first())
        .copied()
        .unwrap_or(Rect {
            height: window.height + GAP + height,
            ..window
        })
}

fn beside(sheet: Rect, works: &[Rect], (width, height): (f64, f64)) -> Option<(f64, f64)> {
    let work = work_area(sheet, works, height);
    let low = sheet.y + sheet.height - height;
    [
        (
            sheet.x + (sheet.width - width) / 2.0,
            sheet.y + sheet.height + GAP,
        ),
        (sheet.x + sheet.width + GAP, low),
        (sheet.x - GAP - width, low),
    ]
    .into_iter()
    .find(|(x, y)| {
        *x >= work.x
            && *y >= work.y
            && x + width <= work.x + work.width
            && y + height <= work.y + work.height
    })
}

fn place(window: Rect, works: &[Rect], (width, height): (f64, f64)) -> (f64, f64) {
    let work = work_area(window, works, height);
    let x = if width + 2.0 * INSET <= window.width {
        window.x + window.width - INSET - width
    } else {
        window.x + (window.width - width) / 2.0
    };
    let below = window.y + window.height + GAP;
    let y = if below + height <= work.y + work.height {
        below
    } else {
        window.y + window.height - INSET - height
    };
    (
        x.clamp(work.x, (work.x + work.width - width).max(work.x)),
        y.clamp(work.y, (work.y + work.height - height).max(work.y)),
    )
}

fn theme(app: &AppHandle) -> String {
    let dark = app
        .get_webview_window(crate::MAIN_WINDOW)
        .and_then(|window| window.theme().ok())
        .is_some_and(|theme| theme == tauri::Theme::Dark);
    if dark { "dark" } else { "light" }.to_owned()
}

#[tauri::command]
pub async fn accessibility_access(webview: Webview) -> Result<Option<Needed>, String> {
    crate::commands::require_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        Ok(crate::macos::settings::needed())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(None)
    }
}

#[tauri::command]
pub async fn permission_guide_open(
    app: AppHandle,
    webview: Webview,
    pane: String,
    language: String,
) -> Result<bool, String> {
    crate::commands::require_main(&webview)?;
    let pane = Pane::named(&pane).ok_or("that pane has no guide")?;
    #[cfg(target_os = "macos")]
    {
        let full = crate::macos::settings::needed().and_then(|needed| needed.full);
        if full.is_some() {
            crate::macos::permissions::accessibility(true);
        }
        crate::commands::launch_link(pane.link())?;
        Ok(show(&app, pane, &language, full))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, pane, language);
        Err("System Settings is a Mac's".to_owned())
    }
}

#[cfg(target_os = "macos")]
fn show(app: &AppHandle, pane: Pane, language: &str, full: Option<String>) -> bool {
    let Some(bundle) = crate::macos::guide::app_bundle() else {
        log::info!("permission guide: not running from an app bundle, the pane is opened alone");
        return false;
    };
    let name = crate::macos::guide::display_name(&bundle);
    let theme = theme(app);
    let window = {
        let _one = BUILDING.lock().unwrap_or_else(PoisonError::into_inner);
        match app.get_webview_window(LABEL) {
            Some(window) => window,
            None => match build(app) {
                Ok(window) => window,
                Err(err) => {
                    log::warn!("permission guide: the card could not be made: {err}");
                    return false;
                }
            },
        }
    };
    let ns_window = match window.ns_window() {
        Ok(ns_window) => full.is_none().then_some(ns_window as usize),
        Err(err) => {
            log::warn!("permission guide: no native window to drag from: {err}");
            None
        }
    };
    let (revision, heard) = {
        let mut state = state();
        state.revision += 1;
        let revision = state.revision;
        state.guide = Some(Guide {
            shown: Shown {
                revision,
                name,
                full,
                language: language.to_owned(),
                theme,
            },
            pane,
            since: Instant::now(),
            size: None,
            placed: None,
            tile: None,
        });
        (revision, current(&state))
    };
    tell(heard);
    on_main(app, Some(revision), move |_, guide| {
        if let Some(ns_window) = ns_window {
            let tile = guide.and_then(|guide| guide.tile).map(native);
            crate::macos::guide::watch_drags(ns_window as *mut std::ffi::c_void, bundle, tile);
        }
    });
    watch(app);
    true
}

static BUILDING: Mutex<()> = Mutex::new(());

fn on_main(
    app: &AppHandle,
    revision: Option<u64>,
    change: impl FnOnce(&tauri::WebviewWindow, Option<&mut Guide>) + Send + 'static,
) {
    let handle = app.clone();
    let queued = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window(LABEL) else {
            return;
        };
        let mut state = state();
        if state.guide.as_ref().map(|guide| guide.shown.revision) != revision {
            return;
        }
        change(&window, state.guide.as_mut());
    });
    if let Err(err) = queued {
        log::warn!("permission guide: the card's window could not be changed: {err}");
    }
}

#[cfg(target_os = "macos")]
fn build(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let window = tauri::WebviewWindowBuilder::new(
        app,
        LABEL,
        tauri::WebviewUrl::App("permission-guide.html".into()),
    )
    .title("")
    .visible(false)
    .transparent(true)
    .decorations(false)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focusable(false)
    .focused(false)
    .resizable(false)
    .inner_size(420.0, 120.0)
    .data_directory(crate::webview_data_dir(app)?)
    .additional_browser_args(crate::WEBVIEW_ARGS)
    .build()?;
    crate::webview_power::low_memory(&window, true);
    crate::overlay::apply_passive_style(&window);
    Ok(window)
}

fn current(state: &State) -> Option<(Channel<Shown>, Shown)> {
    Some((state.channel.clone()?, state.guide.as_ref()?.shown.clone()))
}

fn tell(heard: Option<(Channel<Shown>, Shown)>) {
    if let Some((channel, shown)) = heard
        && let Err(err) = channel.send(shown)
    {
        log::warn!("permission guide: the card did not hear its guide: {err}");
    }
}

#[tauri::command]
pub fn permission_guide_subscribe(webview: Webview, channel: Channel<Shown>) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), LABEL)?;
    let heard = {
        let mut state = state();
        state.channel = Some(channel);
        current(&state)
    };
    tell(heard);
    Ok(())
}

#[tauri::command]
pub fn permission_guide_layout(
    app: AppHandle,
    webview: Webview,
    revision: u64,
    width: f64,
    height: f64,
    tile: Rect,
) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), LABEL)?;
    let finite = [width, height, tile.x, tile.y, tile.width, tile.height]
        .iter()
        .all(|value| value.is_finite());
    if !finite
        || !(200.0..=640.0).contains(&width)
        || !(48.0..=320.0).contains(&height)
        || tile.x < 0.0
        || tile.y < 0.0
        || tile.width <= 0.0
        || tile.height <= 0.0
        || tile.x + tile.width > width
        || tile.y + tile.height > height
    {
        return Err("invalid permission guide bounds".to_owned());
    }
    {
        let mut state = state();
        let Some(guide) = state
            .guide
            .as_mut()
            .filter(|guide| guide.shown.revision == revision)
        else {
            return Ok(());
        };
        guide.size = Some((width, height));
        guide.placed = None;
        guide.tile = Some(tile);
    }
    let window = app
        .get_webview_window(LABEL)
        .ok_or("the permission guide's window is missing")?;
    window
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|err| err.to_string())?;
    #[cfg(target_os = "macos")]
    on_main(&app, Some(revision), |_, guide| {
        if let Some(tile) = guide.and_then(|guide| guide.tile) {
            crate::macos::guide::set_tile(native(tile));
        }
    });
    Ok(())
}

#[cfg(target_os = "macos")]
fn native(rect: Rect) -> crate::macos::ffi::CGRect {
    use crate::macos::ffi::{CGPoint, CGRect, CGSize};
    CGRect {
        origin: CGPoint {
            x: rect.x,
            y: rect.y,
        },
        size: CGSize {
            width: rect.width,
            height: rect.height,
        },
    }
}

#[tauri::command]
pub fn permission_guide_close(
    app: AppHandle,
    webview: Webview,
    revision: u64,
) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), LABEL)?;
    finish(&app, Some(revision));
    Ok(())
}

fn finish(app: &AppHandle, revision: Option<u64>) {
    {
        let mut state = state();
        let current = state.guide.as_ref().map(|guide| guide.shown.revision);
        if current.is_none() || revision.is_some_and(|revision| current != Some(revision)) {
            return;
        }
        state.guide = None;
    }
    on_main(app, None, |window, _| {
        #[cfg(target_os = "macos")]
        crate::macos::guide::stop_drags();
        let _ = window.hide();
    });
}

#[cfg(target_os = "macos")]
fn watch(app: &AppHandle) {
    {
        let mut state = state();
        if state.watching {
            return;
        }
        state.watching = true;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(POLL);
            let (revision, pane, since, size) = {
                let mut state = state();
                let Some(guide) = state.guide.as_ref() else {
                    state.watching = false;
                    return;
                };
                (guide.shown.revision, guide.pane, guide.since, guide.size)
            };
            let seen = look(pane, since);
            match step(&seen, size, &work_areas(&app)) {
                Step::Finish => finish(&app, Some(revision)),
                Step::Hide => on_main(&app, Some(revision), |window, guide| {
                    if let Some(guide) = guide {
                        guide.placed = None;
                    }
                    if window.is_visible().unwrap_or(false) {
                        let _ = window.hide();
                    }
                }),
                Step::Place { x, y } => on_main(&app, Some(revision), move |window, guide| {
                    let Some(guide) = guide else { return };
                    let visible = window.is_visible().unwrap_or(false);
                    if guide.placed == Some((x, y)) && visible {
                        return;
                    }
                    if let Err(err) = window.set_position(tauri::LogicalPosition::new(x, y)) {
                        log::warn!("permission guide: the card could not be moved: {err}");
                        return;
                    }
                    if !visible {
                        let _ = window.show();
                    }
                    guide.placed = Some((x, y));
                }),
            }
        }
    });
}

#[cfg(target_os = "macos")]
fn look(pane: Pane, since: Instant) -> Seen {
    use crate::macos::guide;
    Seen {
        allowed: pane.allowed(),
        elapsed: since.elapsed(),
        settings: guide::settings_pid().map(|pid| {
            let windows = guide::windows(pid);
            Present {
                window: windows.first().map(|frame| Rect {
                    x: frame.origin.x,
                    y: frame.origin.y,
                    width: frame.size.width,
                    height: frame.size.height,
                }),
                sheet: windows.len() > 1,
                in_front: guide::in_front(pid),
            }
        }),
    }
}

#[cfg(target_os = "macos")]
fn work_areas(app: &AppHandle) -> Vec<Rect> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let area = monitor.work_area();
            let position = area.position.to_logical::<f64>(scale);
            let size = area.size.to_logical::<f64>(scale);
            Rect {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = Rect {
        x: 0.0,
        y: 25.0,
        width: 1440.0,
        height: 850.0,
    };
    const SETTINGS: Rect = Rect {
        x: 300.0,
        y: 100.0,
        width: 720.0,
        height: 600.0,
    };
    const CARD: (f64, f64) = (420.0, 100.0);

    fn seen(settings: Option<Present>) -> Seen {
        Seen {
            allowed: false,
            elapsed: Duration::from_secs(2),
            settings,
        }
    }

    const FRONT: Present = Present {
        window: Some(SETTINGS),
        sheet: false,
        in_front: true,
    };

    #[test]
    fn the_card_stands_under_system_settings_at_the_right() {
        assert_eq!(
            place(SETTINGS, &[SCREEN], CARD),
            (300.0 + 720.0 - INSET - 420.0, 100.0 + 600.0 + GAP)
        );
    }

    #[test]
    fn where_the_screen_ends_first_the_card_stands_inside_the_windows_bottom() {
        let low = Rect {
            y: 200.0,
            ..SETTINGS
        };
        let (_, y) = place(low, &[SCREEN], CARD);
        assert_eq!(y, 200.0 + 600.0 - INSET - 100.0);
        assert!(y + CARD.1 <= SCREEN.y + SCREEN.height);
    }

    #[test]
    fn a_window_narrower_than_the_card_has_it_centred_and_never_off_the_screen() {
        let narrow = Rect {
            x: 100.0,
            width: 300.0,
            ..SETTINGS
        };
        assert_eq!(
            place(narrow, &[SCREEN], CARD).0,
            100.0 + (300.0 - 420.0) / 2.0
        );
        let left = Rect {
            x: -10.0,
            width: 300.0,
            ..SETTINGS
        };
        assert_eq!(place(left, &[SCREEN], CARD).0, 0.0);
    }

    #[test]
    fn the_card_goes_on_the_screen_system_settings_is_on() {
        let second = Rect {
            x: 1440.0,
            y: 0.0,
            width: 1920.0,
            height: 1050.0,
        };
        let there = Rect {
            x: 1600.0,
            ..SETTINGS
        };
        let (x, y) = place(there, &[SCREEN, second], CARD);
        assert!(second.contains(x, y));
        assert_eq!(y, 100.0 + 600.0 + GAP);
    }

    #[test]
    fn the_card_never_covers_a_sheet_of_system_settings() {
        let asking = |sheet: Rect| {
            let settings = Present {
                window: Some(sheet),
                sheet: true,
                ..FRONT
            };
            step(&seen(Some(settings)), Some(CARD), &[SCREEN])
        };
        let small = Rect {
            x: 390.0,
            y: 200.0,
            width: 540.0,
            height: 338.0,
        };
        let below = Step::Place {
            x: 390.0 + (540.0 - 420.0) / 2.0,
            y: 200.0 + 338.0 + GAP,
        };
        assert_eq!(asking(small), below);
        let tall = Rect {
            y: 40.0,
            height: 820.0,
            ..small
        };
        let right = Step::Place {
            x: 390.0 + 540.0 + GAP,
            y: 40.0 + 820.0 - 100.0,
        };
        assert_eq!(asking(tall), right);
        let left = Step::Place {
            x: 700.0 - GAP - 420.0,
            y: 40.0 + 820.0 - 100.0,
        };
        assert_eq!(asking(Rect { x: 700.0, ..tall }), left);
        let wide = Rect {
            x: 200.0,
            width: 1000.0,
            ..tall
        };
        assert_eq!(asking(wide), Step::Hide);
    }

    #[test]
    fn the_card_stands_only_while_system_settings_is_in_front_with_its_window_on_screen() {
        assert!(matches!(
            step(&seen(Some(FRONT)), Some(CARD), &[SCREEN]),
            Step::Place { .. }
        ));
        let behind = Present {
            in_front: false,
            ..FRONT
        };
        assert_eq!(step(&seen(Some(behind)), Some(CARD), &[SCREEN]), Step::Hide);
        let closed = Present {
            window: None,
            ..FRONT
        };
        assert_eq!(step(&seen(Some(closed)), Some(CARD), &[SCREEN]), Step::Hide);
        assert_eq!(step(&seen(Some(FRONT)), None, &[SCREEN]), Step::Hide);
    }

    #[test]
    fn the_card_goes_once_the_permission_is_on_system_settings_quits_or_time_is_up() {
        let allowed = Seen {
            allowed: true,
            ..seen(Some(FRONT))
        };
        assert_eq!(step(&allowed, Some(CARD), &[SCREEN]), Step::Finish);
        assert_eq!(step(&seen(None), Some(CARD), &[SCREEN]), Step::Hide);
        let gone = Seen {
            elapsed: LAUNCH,
            ..seen(None)
        };
        assert_eq!(step(&gone, Some(CARD), &[SCREEN]), Step::Finish);
        let old = Seen {
            elapsed: LIFETIME,
            ..seen(Some(FRONT))
        };
        assert_eq!(step(&old, Some(CARD), &[SCREEN]), Step::Finish);
    }

    #[test]
    fn each_pane_with_a_guide_is_a_link_the_main_window_may_open() {
        let commands = include_str!("commands.rs");
        let pane = Pane::named("accessibility").unwrap();
        assert!(commands.contains(&format!("\"{}\"", pane.link())));
        assert_eq!(Pane::named("microphone"), None);
    }

    #[test]
    fn the_cards_window_is_kept_and_changed_only_on_the_main_thread_for_the_guide_still_there() {
        let source = include_str!("permission_guide.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]\nmod tests").next().unwrap();
        let body = |name: &str| {
            production
                .split(&format!("fn {name}("))
                .nth(1)
                .and_then(|rest| rest.split("\n}\n").next())
                .unwrap()
                .to_owned()
        };
        assert!(!production.contains(".destroy()"));
        let show = body("show");
        assert!(show.find("theme(app)").unwrap() < show.find("state()").unwrap());
        assert!(
            show.find("tell(heard)").unwrap() > show.find("(revision, current(&state))").unwrap()
        );
        assert!(body("finish").contains("on_main(app, None,"));
        let watch = body("watch");
        assert!(!watch.contains("get_webview_window"));
        assert_eq!(watch.matches("on_main(&app, Some(revision)").count(), 2);
        let on_main = body("on_main");
        assert!(on_main.contains("!= revision"));
        assert!(body("permission_guide_layout").contains("guide.tile = Some(tile);"));
        assert!(body("permission_guide_layout").contains("on_main(&app, Some(revision)"));
        assert!(show.contains("guide.and_then(|guide| guide.tile)"));
    }

    #[test]
    fn each_command_checks_its_caller() {
        let source = include_str!("permission_guide.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]\nmod tests").next().unwrap();
        let commands: Vec<&str> = production.split("#[tauri::command]").skip(1).collect();
        assert_eq!(commands.len(), 5);
        for command in commands {
            let body = command.split("\n}\n").next().unwrap();
            if ["fn accessibility_access(", "fn permission_guide_open("]
                .iter()
                .any(|name| body.contains(name))
            {
                assert!(body.contains("crate::commands::require_main(&webview)?"));
            } else {
                assert!(body.contains("crate::commands::ensure_caller(webview.label(), LABEL)?"));
            }
        }
    }
}
