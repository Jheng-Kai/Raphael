//! Raphael's desktop shell: a tray app with a hidden main window that starts with Windows and
//! allows only one running copy.

mod agent;
mod avatar;
mod background;
mod commands;
mod computer;
mod core_process;
mod data_layout;
mod device_settings;
mod dictation;
mod first_run;
mod holdtap;
mod hotkey;
mod identity;
mod learn;
mod learned;
#[cfg(target_os = "macos")]
mod macos;
mod media;
mod media_protocol;
mod member_notifications;
#[cfg_attr(not(windows), allow(dead_code))]
mod mic_access;
mod notices;
mod overlay;
mod paste;
mod permission_guide;
mod rpc;
mod schedule_awake;
mod template_file;
mod tray;
mod updates;
mod webview_power;

use std::path::PathBuf;
use std::time::Instant;
use tauri::{AppHandle, Manager, Runtime, WindowEvent, plugin::TauriPlugin};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
use tauri_plugin_window_state::StateFlags;

/// Label of the main window, declared in `tauri.conf.json`.
const MAIN_WINDOW: &str = "main";
/// Label of the overlay window. It is created in Rust, never by the config.
const OVERLAY_WINDOW: &str = "overlay";

/// Nothing is restored: every launch opens at the designed 1280x800, centred, even
/// after the window was maximized last time. Launch policy and the native frame stay under app control.
fn main_window_state_flags() -> StateFlags {
    StateFlags::empty()
}

/// Writes a panic to the log. The release build aborts on a panic (`panic = "abort"`) and has no
/// console, so without this a crash would leave no trace.
///
/// Only the thread and the place are logged, never the message: it can quote the text being
/// handled (a string-slice panic embeds up to 256 characters of its string), and that may be a
/// field the user was dictating into. For the same reason the release build does not hand the
/// panic to the default hook, which would print the message to stderr.
fn log_panics() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("{}", report_panic(info));
        log::logger().flush();
        if cfg!(debug_assertions) {
            default_hook(info);
        }
    }));
}

/// What the log says about the panic that `info` describes.
fn report_panic(info: &std::panic::PanicHookInfo<'_>) -> String {
    let thread = std::thread::current();
    panic_report(thread.name(), info.location())
}

/// What the log says about a panic: where it happened, and nothing it carried.
fn panic_report(thread: Option<&str>, location: Option<&std::panic::Location<'_>>) -> String {
    let thread = thread.unwrap_or("unnamed");
    match location {
        Some(at) => format!(
            "panic in thread {thread} at {}:{}:{}",
            at.file(),
            at.line(),
            at.column()
        ),
        None => format!("panic in thread {thread} at an unknown location"),
    }
}

pub fn run() {
    let launched_at = Instant::now();
    log_panics();
    // A restricted runner can terminate its spawn handle without enumerating processes. Keep
    // every native-test descendant in the same kill-on-close Job before any webview is created.
    #[cfg(windows)]
    let _native_job = if native_journey() {
        let job = core_process::job::Job::new().expect("native journey Job Object");
        job.add_current()
            .expect("native journey process containment");
        Some(job)
    } else {
        None
    };
    let identity = identity::current();
    // Read before `use_own_data` sets it for a development build: only a folder the caller chose
    // keeps the local files (Raphael's picture) away from this build's own local folder.
    let caller_data_dir = std::env::var_os("RAPHAEL_DATA_DIR");
    // SAFETY: no other thread runs yet.
    unsafe { identity::use_own_data(identity) };
    // An app opened from Finder has launchd's PATH; the core runs the CLIs from the shell's.
    // SAFETY: no other thread runs yet.
    #[cfg(target_os = "macos")]
    unsafe {
        macos::shell_path::adopt_login_path()
    };
    let local_dir = identity.local_dir(caller_data_dir, identity::user_folders().1);
    let mut context = tauri::generate_context!();
    identity.apply(context.config_mut());
    if native_journey() {
        let directory = PathBuf::from(
            std::env::var_os("RAPHAEL_DATA_DIR").expect("native journeys require RAPHAEL_DATA_DIR"),
        );
        assert!(
            directory.is_absolute(),
            "native journey data must be absolute"
        );
        context.config_mut().app.app_directories_override = Some(
            serde_json::from_value(serde_json::json!({
                "config": directory, "data": directory, "localData": directory,
                "cache": directory.join("cache"), "log": directory.join("logs")
            }))
            .expect("native journey directories"),
        );
    }

    let builder = startup_plugins(
        tauri::Builder::default(),
        |app, args| {
            log::info!("another launch handed over");
            // A template file double-clicked while the app runs: the window shows its import review.
            let template = template_file::offer(&args);
            if template {
                log::info!("a member template file was handed over");
                commands::tell_main_window(commands::MainEvent::TemplateFile);
            }
            if template || first_run::opens_at_start(&args) {
                log::info!("manual launch handed over: showing the main window");
                show_main_window(app);
            }
        },
        data_layout::migrate_at_start,
    );

    early_state(builder)
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .arg("--autostart")
                .app_name(identity.autostart_name)
                .build(),
        )
        // After the data layout: it reads the window position from the folder the migration
        // moves it to.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_denylist(&[OVERLAY_WINDOW])
                .with_state_flags(main_window_state_flags())
                .build(),
        )
        .plugin(log_plugin())
        // The file dialog of 頭像 (avatar.rs). Used from Rust only: no page may open it.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            // The app lives in the tray, so closing the main window only hides it.
            // "Quit" in the tray menu is the way out.
            if window.label() == MAIN_WINDOW
                && (!native_journey()
                    || std::env::var_os("RAPHAEL_TEST_NATIVE_WINDOW_LIFECYCLE")
                        .is_some_and(|value| value == "1"))
                && let WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                if let Err(err) = window.hide() {
                    log::warn!("could not hide the main window: {err}");
                } else if let Some(webview) = window.app_handle().get_webview_window(MAIN_WINDOW) {
                    webview_power::main_active(&webview, false);
                    dock_icon(window.app_handle(), false);
                }
            }
            if window.label() == MAIN_WINDOW
                && matches!(event, WindowEvent::ThemeChanged(_))
                && let Some(webview) = window.app_handle().get_webview_window(MAIN_WINDOW)
            {
                paint_backdrop(&webview);
            }
            if window.label() == MAIN_WINDOW
                && let WindowEvent::Focused(focused) = event
            {
                MAIN_FOCUSED.store(*focused, std::sync::atomic::Ordering::SeqCst);
            }
            if window.label() == MAIN_WINDOW
                && matches!(event, WindowEvent::Resized(_))
                && let Some(webview) = window.app_handle().get_webview_window(MAIN_WINDOW)
            {
                let active =
                    !window.is_minimized().unwrap_or(false) && window.is_visible().unwrap_or(false);
                webview_power::main_active(&webview, active);
            }
        })
        // Tauri keeps only the last `invoke_handler` call, so every command of the app goes into
        // this one list.
        .register_asynchronous_uri_scheme_protocol(media_protocol::SCHEME, media_protocol::handle)
        .invoke_handler(tauri::generate_handler![
            commands::floating_controls,
            overlay::overlay_subscribe,
            overlay::overlay_log,
            overlay::overlay_frame,
            overlay::overlay_confirm,
            overlay::overlay_cancel,
            commands::core_call,
            learned::learned_subscribe,
            learned::learned_layout,
            learned::learned_painted,
            learned::learned_finish,
            permission_guide::permission_guide_open,
            permission_guide::permission_guide_subscribe,
            permission_guide::permission_guide_layout,
            permission_guide::permission_guide_close,
            commands::pick_import_source,
            commands::pick_output_folder,
            commands::member_template_file,
            commands::member_template_pending,
            commands::show_template_export,
            commands::schedule_keep_awake_get,
            commands::schedule_keep_awake_set,
            commands::device_settings_get,
            commands::device_settings_set,
            commands::device_computer_app_remove,
            commands::keyboard_has_altgr,
            commands::accessibility_access,
            commands::owner_clipboard_text,
            commands::owner_clipboard_sequence,
            commands::open_link,
            commands::open_external_url,
            commands::clipboard_text,
            commands::open_attachment,
            commands::copy_attachment,
            commands::attachment_source,
            updates::update_control,
            commands::open_team_file,
            commands::open_library_file,
            commands::report_save,
            commands::hotkeys_pause,
            commands::window_hotkey,
            commands::main_window_forward,
            commands::hotkeys_practice,
            commands::overlay_rehearse,
            commands::mic_access,
            commands::microphone_permission,
            commands::microphone_ask,
            commands::main_events,
            commands::agent_ask_text,
            commands::agent_retract,
            commands::agent_voice_composed,
            commands::agent_question_open,
            commands::agent_question_answer,
            commands::agent_page_shown,
            avatar::avatar_pick,
            avatar::avatar_save,
            avatar::avatar_get,
            avatar::avatar_clear,
        ])
        .setup(move |app| {
            // A menu bar extra until the main window opens (`dock_icon`).
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            if let Err(error) = schedule_awake::get() {
                log::warn!("could not restore scheduler awake setting: {error}");
            }
            // Tauri keeps only the last `setup` call, so each part of the app starts in its own
            // section of this one closure, in dependency order: a part that needs another part's
            // handle comes after it.

            // ---- Data folders ----
            // What the move of files from earlier builds did (it ran before the log existed), and
            // the copy of the speech models when they could not be renamed.
            let migration = take_migration(app.handle());

            // ---- Python core ----
            // Start before creating any webviews so that Python initializes alongside them.
            // The app does not need it to run (tray, settings), so a core that cannot be started
            // is logged and the app carries on without dictation.
            match core_process::resolve_app_core_command(app.handle())
                .map(|mut command| {
                    // Models that could not be moved yet stay usable where they are.
                    if let Some(dir) = &migration.models_dir {
                        command
                            .env
                            .push(("RAPHAEL_MODELS_DIR".to_owned(), dir.display().to_string()));
                    }
                    command
                })
                .and_then(core_process::CoreProcess::start)
            {
                Ok(core) => {
                    app.manage(core);
                    log::info!(
                        "start-up: core spawned {} ms after launch",
                        launched_at.elapsed().as_millis()
                    );
                }
                Err(err) => log::error!("the Python core is not running: {err}"),
            }

            for (level, message) in &migration.notes {
                log::log!(*level, "data folders: {message}");
            }
            if let Some(job) = migration.copy {
                spawn_models_copy(job);
            }

            // ---- Device settings, read ----
            // `device.json` is in the app state before the main window exists, so that the page's
            // first read finds it (a first run that read nothing skipped the guide).
            let device = commands::load_device_settings(app.handle());

            // ---- Main window ----
            // Created here rather than from the config so that it gets the webview data folder
            // like the overlay does, after the migration has put the old data there.
            create_main_window(app.handle(), &device)?;
            log::info!(
                "start-up: main window created {} ms after launch",
                launched_at.elapsed().as_millis()
            );

            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                match window.is_decorated() {
                    Ok(decorated) => log::info!("Main window native decorations: {decorated}"),
                    Err(error) => log::warn!("could not inspect the main window frame: {error}"),
                }
            }

            // ---- Raphael's picture ----
            // Kept in this build's own local data folder, which only Windows has (avatar.rs,
            // `Identity::local_dir`): a development build never changes the release's picture.
            if let Some(local) = &local_dir {
                app.manage(std::sync::Arc::new(avatar::AvatarStore::new(local)));
            }

            // ---- Tray ----
            // Its menu starts in the default language with no microphones: it names the one in
            // use and speaks the interface language, which the device settings (below) know.
            if !native_journey() {
                tray::build(app.handle())?;
            }

            // ---- Overlay ----
            // Raphael's emblem in the bottom-right corner, 150 px with subtitles in Traditional
            // Chinese until the settings say otherwise (`Overlay::apply_settings`). The dictation
            // controller takes it from the app state as `Arc<Overlay>`. Without the overlay the
            // app still works, so a failure is only logged.
            if !native_journey() {
                match overlay::Overlay::create(app.handle(), 150, "on", "zh-TW") {
                    Ok(overlay) => {
                        app.manage(overlay);
                        log::info!(
                            "start-up: overlay created {} ms after launch",
                            launched_at.elapsed().as_millis()
                        );
                    }
                    Err(err) => log::error!("could not create the overlay window: {err}"),
                }
            }

            // ---- Learned corrections ----
            // Learned corrections have their own passive window, including isolated native tests.
            if let Err(err) = learned::start(app.handle()) {
                log::error!("could not create the learned word window: {err}");
            }

            // ---- Hotkeys ----
            // The hotkey service reports key events on this channel; the dictation controller
            // (below) takes the receiving end. The service sits in the app state as an `Arc` so
            // the controller can hold it too. If the keyboard hook cannot start, the app runs on
            // without hotkeys.
            let (hotkey_events, hotkey_event_rx) = tokio::sync::mpsc::unbounded_channel();
            let dictation_mode = dictation::ModeCell::default();
            // End-to-end runs press the keys with SendInput, which the hook ignores otherwise.
            // Development builds only.
            #[cfg(debug_assertions)]
            if std::env::var_os("RAPHAEL_TEST_INJECTED_KEYS").is_some_and(|value| value == "1") {
                log::warn!("hotkeys: injected key presses count (RAPHAEL_TEST_INJECTED_KEYS=1)");
                handy_keys::accept_injected_input(true);
            }
            let hotkey_event_rx = {
                match hotkey::HotkeyService::start(
                    &hotkey::Bindings::default(),
                    hotkey_events,
                    dictation_mode.clone(),
                ) {
                    Ok(service) => {
                        #[cfg(windows)]
                        for window in app.webview_windows().values() {
                            service.guard_system_menu(window);
                        }
                        app.manage(std::sync::Arc::new(service));
                        Some(hotkey_event_rx)
                    }
                    Err(err) => {
                        log::error!("global hotkeys are off: {err}");
                        None
                    }
                }
            };

            // ---- Dictation controller ----
            // Ties the hotkeys, the core, the overlay and pasting together. It takes whatever of
            // them started; without the core, dictation is off.
            #[cfg(any(windows, target_os = "macos"))]
            dictation::spawn(app.handle(), hotkey_event_rx, dictation_mode);
            #[cfg(not(any(windows, target_os = "macos")))]
            {
                log::error!("dictation needs Windows or macOS");
                drop(hotkey_event_rx);
            }

            // ---- Operating the desktop ----
            // The shell's half of a run on the owner's desktop: the core's requests answered with
            // UI Automation, the 「操作中」 overlay, the watch on the owner's own input. It takes
            // the core and the overlay from the app state; without the core there is no run.
            #[cfg(any(windows, target_os = "macos"))]
            if !native_journey() {
                computer::spawn(app.handle());
            }

            // ---- Device settings, in force ----
            // Puts them in force (hotkeys, overlay size and subtitles, theme, autostart) and keeps
            // the core told which microphone to use. It takes the overlay, the core and the
            // hotkeys from the app state, so it comes after them.
            commands::start(app.handle(), device);
            updates::start(app.handle());

            // A member's desktop notices follow the core even while the main window is hidden.
            member_notifications::spawn(app.handle());

            // ---- A template file the app was opened with ----
            // Double-clicked in the file manager (the installer's file association): the window takes
            // its text when it has loaded (`member_template_pending`) and shows the import review.
            template_file::offer(&std::env::args().collect::<Vec<_>>());

            // ---- First run ----
            // Until the first-run guide has been gone through, the main window opens by itself.
            // It reads the device settings, so it comes after them.
            if native_journey() && !startup_journey() {
                show_main_window(app.handle());
            } else {
                first_run::start(app.handle());
            }

            Ok(())
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            // Finder hands a double-clicked template file to the app with an event, not on the
            // command line as Windows does: the running app shows its import review the same way.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                let mut args = vec![String::new()];
                args.extend(
                    urls.iter()
                        .filter_map(|url| url.to_file_path().ok())
                        .map(|path| path.display().to_string()),
                );
                if template_file::offer(&args) {
                    log::info!("a member template file was handed over");
                    commands::tell_main_window(commands::MainEvent::TemplateFile);
                    show_main_window(app);
                }
            }
            // Opening the app again from Finder, Launchpad or Spotlight while it runs does not
            // start a second copy on macOS: the running one is told to reopen, and shows its main
            // window, as a second launch does on Windows.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                show_main_window(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

/// Whether the main window has the keyboard focus, as its focus events last said. Read without
/// waiting for the main thread (the dictation controller asks while it holds its state).
static MAIN_FOCUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether the main window has the keyboard focus (see [`MAIN_FOCUSED`]).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn main_window_focused() -> bool {
    MAIN_FOCUSED.load(std::sync::atomic::Ordering::SeqCst)
}

/// What the data migration did, from its plugin to `setup`, which logs it and starts the copy.
struct Migration(std::sync::Mutex<Option<data_layout::Outcome>>);

/// Isolated debug instances never claim the owner's single-instance lock or desktop hooks.
pub(crate) fn native_journey() -> bool {
    cfg!(debug_assertions)
        && std::env::var_os("RAPHAEL_TEST_NATIVE").is_some_and(|value| value == "1")
}

pub(crate) fn startup_journey() -> bool {
    native_journey()
        && std::env::var_os("RAPHAEL_TEST_NATIVE_STARTUP").is_some_and(|value| value == "1")
}

/// The first plugins, which decide whether this launch runs at all and prepare what everything
/// else opens. Plugins start in the order they are added, all of them before `setup`.
///
/// - Single instance: a second launch (from the Start menu, a shortcut, or Windows at sign-in
///   with `--autostart`) hands its arguments to the running copy, which calls `on_second_launch`,
///   and exits there: it makes no window, core, keyboard hook or tray icon, and migrates nothing.
/// - Data layout: `migrate` moves the files of earlier builds before any window, the window
///   position or the core opens them, and only in the copy that keeps running, since a running
///   app's webview and core hold those folders open.
fn startup_plugins<R: Runtime>(
    builder: tauri::Builder<R>,
    on_second_launch: impl Fn(&AppHandle<R>, Vec<String>) + Send + Sync + 'static,
    migrate: impl FnOnce() -> data_layout::Outcome + Send + 'static,
) -> tauri::Builder<R> {
    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    let builder = if native_journey() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(
            move |app, args, _cwd| on_second_launch(app, args),
        ))
    };
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    let _ = on_second_launch;
    builder.plugin(
        tauri::plugin::Builder::<R>::new("raphael-data-layout")
            .setup(move |app, _api| {
                app.manage(Migration(std::sync::Mutex::new(Some(migrate()))));
                Ok(())
            })
            .build(),
    )
}

/// [`startup_plugins`] with `on_migrate` in place of the data migration, for the tests that
/// launch the app twice (`tests/second_launch.rs`). Not part of the app.
#[doc(hidden)]
pub fn startup_plugins_for_tests<R: Runtime>(
    builder: tauri::Builder<R>,
    on_second_launch: impl Fn(&AppHandle<R>, Vec<String>) + Send + Sync + 'static,
    on_migrate: impl FnOnce() + Send + 'static,
) -> tauri::Builder<R> {
    startup_plugins(builder, on_second_launch, move || {
        on_migrate();
        data_layout::Outcome::default()
    })
}

/// The state a page may ask for from its first moment, managed on the builder before any window
/// exists. A page that asks before `setup` has managed a state panics in `state()`, and the
/// release build aborts: the sidebar's update notice asks `update_control` as soon as it loads,
/// which on a warm webview (the second start, after an upgrade) came before `setup` reached
/// `updates::start`. The device settings had the same race once (`load_device_settings`).
fn early_state<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .manage(overlay::mouse::Windows::default())
        .manage(learned::State::default())
        // A stored attachment under a stable, cacheable URL for the main window (media_protocol.rs).
        .manage(media_protocol::MediaGrants::default())
        .manage(updates::Updates::default())
}

/// Takes what the data migration did; a later call gets nothing to do.
fn take_migration<R: Runtime>(app: &AppHandle<R>) -> data_layout::Outcome {
    app.try_state::<Migration>()
        .and_then(|migration| migration.0.lock().ok()?.take())
        .unwrap_or_default()
}

/// The webview's data folder for every window: `WebView2` in Raphael's local folder.
pub(crate) fn webview_data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()?
        .join(data_layout::WEBVIEW_DIR))
}

/// The first run's window is the guide's card (guide-window.ts: its width and height under the 32 px control strip), so the
/// guide never resizes the window it opened in, and the app keeps those bounds when the guide ends: a step from the guide to the
/// app is a step into a page, not a new window.
const GUIDE_WINDOW: (f64, f64) = (1080.0, 720.0 + 32.0);

/// The size the main window opens at: the guide's while the guide is still to come, else the config's designed one.
fn opening_size(onboarded: bool) -> Option<(f64, f64)> {
    (!onboarded).then_some(GUIDE_WINDOW)
}

/// What shows behind the page, in the colours of the app's own `--side`: a webview paints white until its page has,
/// and a window that is shown or resized shows that white at its edge. It follows the theme the window wears.
fn backdrop(theme: tauri::Theme) -> tauri::window::Color {
    match theme {
        tauri::Theme::Light => tauri::window::Color(247, 247, 247, 255),
        _ => tauri::window::Color(0, 0, 0, 255),
    }
}

/// Paints the window's backdrop for the theme it wears now (dark when that cannot be read).
pub(crate) fn paint_backdrop<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    let theme = window.theme().unwrap_or(tauri::Theme::Dark);
    if let Err(err) = window.set_background_color(Some(backdrop(theme))) {
        log::warn!("could not paint the window's backdrop: {err}");
    }
}

/// Builds the main window from its entry in the config, with the shared webview data folder.
fn create_main_window(
    app: &AppHandle,
    device: &device_settings::DeviceSettings,
) -> tauri::Result<()> {
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN_WINDOW)
    else {
        log::error!("the config has no main window");
        return Ok(());
    };
    // Dark until the window says which theme it wears (a light one is painted just below, before the window is shown).
    let first_paint = match device.appearance {
        device_settings::Appearance::Light => tauri::Theme::Light,
        _ => tauri::Theme::Dark,
    };
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, config)?
        .data_directory(webview_data_dir(app)?)
        .background_color(backdrop(first_paint));
    if let Some((width, height)) = opening_size(device.onboarded) {
        builder = builder.inner_size(width, height).center();
    }
    if startup_journey() {
        builder = builder
            .initialization_script(include_str!("../../scripts/look/native/startup-probe.js"));
    }
    let window = builder.build()?;
    paint_backdrop(&window);
    Ok(())
}

/// Copies the speech models to their new folder without holding anything up.
fn spawn_models_copy(job: data_layout::CopyJob) {
    let spawned = std::thread::Builder::new()
        .name("raphael-models-copy".into())
        .spawn(move || match data_layout::run_copy(&job) {
            Ok(()) => log::info!(
                "data folders: copied the models to {}; the old folder goes at the next start",
                job.to.display()
            ),
            Err(err) => log::warn!("data folders: could not copy the models: {err}"),
        });
    if let Err(err) = spawned {
        log::warn!("data folders: could not start the models copy: {err}");
    }
}

/// Shows the main window, restores it if it was minimized, and gives it focus.
fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        log::warn!("the main window does not exist");
        return;
    };
    dock_icon(app, true);
    webview_power::main_active(&window, true);
    let shown = window
        .unminimize()
        .and_then(|()| window.show())
        .and_then(|()| {
            webview_power::main_shown();
            window.set_focus()
        });
    if let Err(err) = shown {
        log::warn!("could not show the main window: {err}");
    }
}

/// Whether Raphael shows in the Dock and the app switcher: only while its main window is open, as
/// it shows on the taskbar of Windows only then. The rest of the time it is a menu bar extra.
fn dock_icon<R: Runtime>(app: &AppHandle<R>, shown: bool) {
    #[cfg(target_os = "macos")]
    {
        let policy = if shown {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        if let Err(err) = app.set_activation_policy(policy) {
            log::warn!("could not change the Dock icon: {err}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, shown);
}

/// Logging to stdout (visible in `tauri dev`) and to `raphael.log` in the app log directory
/// (`%LOCALAPPDATA%\Raphael\logs`), with local timestamps. The file rotates at 1 MB
/// and the three newest rotated files are kept. `RAPHAEL_LOG=debug` (or `trace`) logs more, for
/// tracking a problem down.
fn log_plugin<R: Runtime>() -> TauriPlugin<R> {
    let level = std::env::var("RAPHAEL_LOG")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(log::LevelFilter::Info);
    tauri_plugin_log::Builder::new()
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::LogDir {
                file_name: Some("raphael".into()),
            }),
        ])
        .level(level)
        // Other crates (the webview, the HTTP stack) stay at Info even when Raphael logs more.
        .level_for("tao", log::LevelFilter::Info)
        .level_for("wry", log::LevelFilter::Info)
        // Suppress per-modifier hook diagnostics; keep actual Raphael hotkey events visible.
        .level_for("handy_keys", log::LevelFilter::Info)
        .level_for("app_lib::hotkey", log::LevelFilter::Debug)
        // Keep overlay event delivery and page diagnostics visible during normal dictations.
        .level_for("app_lib::overlay", log::LevelFilter::Debug)
        .max_file_size(1_000_000)
        .rotation_strategy(RotationStrategy::KeepSome(3))
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .build()
}

#[cfg(test)]
mod early_state_tests {
    use super::*;

    /// A page may ask for these before `setup` has run: they are there as soon as the app is built.
    #[test]
    fn a_page_finds_the_update_state_before_setup_runs() {
        let app = early_state(tauri::test::mock_builder())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("the mock app builds");
        assert!(app.try_state::<updates::Updates>().is_some());
        assert!(app.try_state::<overlay::mouse::Windows>().is_some());
        assert!(app.try_state::<learned::State>().is_some());
        assert!(app.try_state::<media_protocol::MediaGrants>().is_some());
    }
}

#[cfg(test)]
mod panic_report_tests {
    use super::*;

    #[test]
    fn a_panic_is_reported_by_thread_and_place_only() {
        let here = std::panic::Location::caller();
        let report = panic_report(Some("raphael-learn"), Some(here));
        assert_eq!(
            report,
            format!(
                "panic in thread raphael-learn at {}:{}:{}",
                here.file(),
                here.line(),
                here.column()
            )
        );
        assert!(report.contains("lib.rs"));
    }

    #[test]
    fn an_unnamed_thread_or_unknown_place_is_still_reported() {
        assert_eq!(
            panic_report(None, None),
            "panic in thread unnamed at an unknown location"
        );
    }

    #[test]
    fn a_hook_built_from_the_report_never_sees_the_message() {
        // The report is built from the thread name and the location alone: whatever the panic
        // carried, including a quoted slice of dictated text, has no way in.
        let secret = "text the user dictated";
        let reports = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = reports.clone();
        let previous = std::panic::take_hook();
        // The report is built by the same function the real hook logs.
        std::panic::set_hook(Box::new(move |info| {
            seen.lock().unwrap().push(report_panic(info));
        }));
        let outcome = std::panic::catch_unwind(|| {
            let text = String::from(secret);
            // A slice error quotes the string it sliced in its message.
            let _ = &text[..1_000];
        });
        std::panic::set_hook(previous);
        assert!(outcome.is_err());
        let thread = std::thread::current();
        let mine = format!("panic in thread {} at ", thread.name().unwrap_or("unnamed"));
        let reports = reports.lock().unwrap();
        assert!(reports.iter().any(|report| report.starts_with(&mine)));
        assert!(reports.iter().all(|report| !report.contains(secret)));
    }
}

#[cfg(test)]
mod window_state_tests {
    use super::*;

    #[test]
    fn every_launch_opens_at_the_designed_size_not_the_last_maximized_window() {
        // A maximized last session reopened full screen; the owner expects the designed small window.
        let flags = main_window_state_flags();
        assert!(!flags.intersects(
            StateFlags::SIZE
                | StateFlags::POSITION
                | StateFlags::MAXIMIZED
                | StateFlags::FULLSCREEN
        ));
        assert!(!flags.intersects(StateFlags::VISIBLE | StateFlags::DECORATIONS));
    }

    #[test]
    fn the_first_run_opens_at_the_guides_size_and_a_later_launch_at_the_designed_one() {
        // The guide's card under its control strip (guide-window.ts); the app that follows keeps it, so nothing resizes.
        assert_eq!(opening_size(false), Some((1080.0, 752.0)));
        assert_eq!(opening_size(true), None);
    }

    #[test]
    fn the_window_is_painted_dark_or_light_with_its_theme_never_white_behind_a_page() {
        assert_eq!(
            backdrop(tauri::Theme::Dark),
            tauri::window::Color(0, 0, 0, 255)
        );
        assert_eq!(
            backdrop(tauri::Theme::Light),
            tauri::window::Color(247, 247, 247, 255)
        );
        for theme in [tauri::Theme::Dark, tauri::Theme::Light] {
            assert_ne!(backdrop(theme), tauri::window::Color(255, 255, 255, 255));
        }
    }

    #[test]
    fn ctrl_plus_and_minus_zoom_the_main_window_within_three_steps() {
        // Ctrl + plus / minus supports three zoom steps either way: the app's
        // window-zoom.ts handles the keys, so WebView2's own 25%-500% zoom keys stay off.
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let main = config["app"]["windows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w["label"] == MAIN_WINDOW)
            .unwrap();
        assert_eq!(main["zoomHotkeysEnabled"], false);
        let chrome: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/main-window-chrome.json")).unwrap();
        assert!(
            chrome["permissions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p == "core:webview:allow-set-webview-zoom")
        );
    }
}
