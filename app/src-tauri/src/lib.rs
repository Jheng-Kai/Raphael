mod agent;
mod avatar;
mod background;
mod commands;
mod conversation;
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
mod phone;
mod remote;
mod rpc;
mod schedule_awake;
mod template_file;
mod trackpad;
mod tray;
mod update_files;
mod updates;
mod webview_power;

use std::path::PathBuf;
use std::time::Instant;
use tauri::{AppHandle, Manager, Runtime, WindowEvent, plugin::TauriPlugin};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
use tauri_plugin_window_state::StateFlags;

const MAIN_WINDOW: &str = "main";
const OVERLAY_WINDOW: &str = "overlay";

fn main_window_state_flags() -> StateFlags {
    StateFlags::empty()
}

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

fn report_panic(info: &std::panic::PanicHookInfo<'_>) -> String {
    let thread = std::thread::current();
    panic_report(thread.name(), info.location())
}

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
    #[cfg(target_os = "macos")]
    if media::MacMedia::player_probe() {
        return;
    }
    let launched_at = Instant::now();
    log_panics();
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
    let caller_data_dir = std::env::var_os("RAPHAEL_DATA_DIR");
    unsafe { identity::use_own_data(identity) };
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
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_denylist(&[OVERLAY_WINDOW])
                .with_state_flags(main_window_state_flags())
                .build(),
        )
        .plugin(log_plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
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
                    remote::window_closed(window.app_handle());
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
        .register_asynchronous_uri_scheme_protocol(media_protocol::SCHEME, media_protocol::handle)
        .invoke_handler(tauri::generate_handler![
            commands::floating_controls,
            overlay::overlay_subscribe,
            overlay::overlay_log,
            overlay::overlay_frame,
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
            commands::keyboard_has_altgr,
            permission_guide::accessibility_access,
            commands::owner_clipboard_text,
            commands::owner_clipboard_sequence,
            commands::open_link,
            commands::open_external_url,
            commands::clipboard_text,
            commands::open_attachment,
            commands::attachment_bytes,
            commands::copy_attachment,
            commands::save_attachment,
            commands::save_picture,
            commands::reveal_attachment,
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
            remote::phone_control,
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
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            #[cfg(not(target_os = "macos"))]
            if let Ok(exe) = std::env::current_exe() {
                update_files::settle(&exe);
            }
            if let Err(error) = schedule_awake::get() {
                log::warn!("could not restore scheduler awake setting: {error}");
            }

            let migration = take_migration(app.handle());

            match core_process::resolve_app_core_command(app.handle())
                .map(|mut command| {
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

            let device = commands::load_device_settings(app.handle());

            create_main_window(app.handle(), &device)?;
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                trackpad::watch(&window);
            }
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

            if let Some(local) = &local_dir {
                app.manage(std::sync::Arc::new(avatar::AvatarStore::new(local)));
            }

            if !native_journey() {
                tray::build(app.handle())?;
            }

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

            if let Err(err) = learned::start(app.handle()) {
                log::error!("could not create the learned word window: {err}");
            }

            let (hotkey_events, hotkey_event_rx) = tokio::sync::mpsc::unbounded_channel();
            let dictation_mode = dictation::ModeCell::default();
            #[cfg(debug_assertions)]
            if std::env::var_os("RAPHAEL_TEST_INJECTED_KEYS").is_some_and(|value| value == "1") {
                log::warn!("hotkeys: injected key presses count (RAPHAEL_TEST_INJECTED_KEYS=1)");
                handy_keys::accept_injected_input(true);
            }
            let hotkey_event_rx = {
                match hotkey::HotkeyService::start(
                    &commands::initial_hotkey_bindings(&device),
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

            #[cfg(any(windows, target_os = "macos"))]
            dictation::spawn(app.handle(), hotkey_event_rx, dictation_mode);
            #[cfg(not(any(windows, target_os = "macos")))]
            {
                log::error!("dictation needs Windows or macOS");
                drop(hotkey_event_rx);
            }

            commands::start(app.handle(), device);
            remote::start(app.handle());
            updates::start(app.handle());

            member_notifications::spawn(app.handle());

            template_file::offer(&std::env::args().collect::<Vec<_>>());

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
            if let tauri::RunEvent::Exit = &event {
                remote::quit(app);
            }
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
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                show_main_window(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

static MAIN_FOCUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn main_window_focused() -> bool {
    MAIN_FOCUSED.load(std::sync::atomic::Ordering::SeqCst)
}

struct Migration(std::sync::Mutex<Option<data_layout::Outcome>>);

pub(crate) fn native_journey() -> bool {
    cfg!(debug_assertions)
        && std::env::var_os("RAPHAEL_TEST_NATIVE").is_some_and(|value| value == "1")
}

pub(crate) fn startup_journey() -> bool {
    native_journey()
        && std::env::var_os("RAPHAEL_TEST_NATIVE_STARTUP").is_some_and(|value| value == "1")
}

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

fn early_state<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .manage(overlay::mouse::Windows::default())
        .manage(learned::State::default())
        .manage(media_protocol::MediaGrants::default())
        .manage(updates::Updates::default())
}

fn take_migration<R: Runtime>(app: &AppHandle<R>) -> data_layout::Outcome {
    app.try_state::<Migration>()
        .and_then(|migration| migration.0.lock().ok()?.take())
        .unwrap_or_default()
}

pub(crate) fn webview_data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()?
        .join(data_layout::WEBVIEW_DIR))
}

pub(crate) const WEBVIEW_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-lcd-text";

const GUIDE_WINDOW: (f64, f64) = (1080.0, 720.0 + 32.0);

fn opening_size(onboarded: bool) -> Option<(f64, f64)> {
    (!onboarded).then_some(GUIDE_WINDOW)
}

fn backdrop(theme: tauri::Theme) -> tauri::window::Color {
    match theme {
        tauri::Theme::Light => tauri::window::Color(245, 245, 245, 255),
        _ => tauri::window::Color(14, 14, 14, 255),
    }
}

pub(crate) fn paint_backdrop<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    let theme = window.theme().unwrap_or(tauri::Theme::Dark);
    if let Err(err) = window.set_background_color(Some(backdrop(theme))) {
        log::warn!("could not paint the window's backdrop: {err}");
    }
}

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
    let first_paint = match device.appearance {
        device_settings::Appearance::Light => tauri::Theme::Light,
        _ => tauri::Theme::Dark,
    };
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, config)?
        .data_directory(webview_data_dir(app)?)
        .additional_browser_args(WEBVIEW_ARGS)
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

const LINK_LOG_TARGETS: &[&str] = &[
    "iroh",
    "iroh_base",
    "iroh_dns",
    "iroh_metrics",
    "iroh_relay",
    "n0_dns_resolver",
    "n0_error",
    "n0_future",
    "n0_watcher",
    "netwatch",
    "noq",
    "noq_proto",
    "noq_udp",
    "tracing::span",
];

fn log_plugin<R: Runtime>() -> TauriPlugin<R> {
    let level = std::env::var("RAPHAEL_LOG")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(log::LevelFilter::Info);
    let mut builder = tauri_plugin_log::Builder::new()
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::LogDir {
                file_name: Some("raphael".into()),
            }),
        ])
        .level(level);
    for &target in LINK_LOG_TARGETS {
        builder = builder.level_for(target, level.min(log::LevelFilter::Warn));
    }
    builder
        .level_for("tao", log::LevelFilter::Info)
        .level_for("wry", log::LevelFilter::Info)
        .level_for("handy_keys", log::LevelFilter::Info)
        .level_for("app_lib::hotkey", log::LevelFilter::Debug)
        .level_for("app_lib::overlay", log::LevelFilter::Debug)
        .max_file_size(1_000_000)
        .rotation_strategy(RotationStrategy::KeepSome(3))
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .build()
}

#[cfg(test)]
mod early_state_tests {
    use super::*;

    #[test]
    fn link_span_and_transport_targets_are_filtered() {
        let mut targets = include_str!("../Cargo.lock")
            .lines()
            .filter_map(|line| {
                line.strip_prefix("name = ")
                    .map(|name| name.trim_matches('"'))
            })
            .filter(|name| {
                ["iroh", "n0-", "noq", "netwatch"]
                    .iter()
                    .any(|prefix| name.starts_with(prefix))
            })
            .filter(|name| !name.ends_with("-derive") && !name.ends_with("-macros"))
            .map(|name| name.replace('-', "_"))
            .collect::<Vec<_>>();
        targets.push("tracing::span".into());
        assert_eq!(targets, LINK_LOG_TARGETS);
    }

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
        let secret = "text the user dictated";
        let reports = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = reports.clone();
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            seen.lock().unwrap().push(report_panic(info));
        }));
        let outcome = std::panic::catch_unwind(|| {
            let text = String::from(secret);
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
mod webview_args_tests {
    use super::WEBVIEW_ARGS;

    #[test]
    fn every_window_shares_one_set_of_browser_arguments_and_draws_greyscale_text() {
        for (name, source) in [
            ("lib.rs", include_str!("lib.rs")),
            ("overlay.rs", include_str!("overlay.rs")),
            ("learned.rs", include_str!("learned.rs")),
            ("permission_guide.rs", include_str!("permission_guide.rs")),
        ] {
            let production = source.split("#[cfg(test)]").next().unwrap();
            let builders = production.matches(".data_directory(").count();
            assert!(builders > 0, "{name} builds a window");
            assert_eq!(
                production.matches(".additional_browser_args(").count(),
                builders,
                "{name}: every window on the shared data folder passes the same arguments"
            );
            assert_eq!(
                production
                    .matches("additional_browser_args(crate::WEBVIEW_ARGS)")
                    .count()
                    + production
                        .matches("additional_browser_args(WEBVIEW_ARGS)")
                        .count(),
                builders,
                "{name}"
            );
        }
        assert!(WEBVIEW_ARGS.contains("--disable-lcd-text"));
        assert!(
            WEBVIEW_ARGS
                .starts_with("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection")
        );
    }
}

#[cfg(test)]
mod window_state_tests {
    use super::*;

    #[test]
    fn every_launch_opens_at_the_designed_size_not_the_last_maximized_window() {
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
        assert_eq!(opening_size(false), Some((1080.0, 752.0)));
        assert_eq!(opening_size(true), None);
    }

    #[test]
    fn the_window_is_painted_dark_or_light_with_its_theme_never_white_behind_a_page() {
        assert_eq!(
            backdrop(tauri::Theme::Dark),
            tauri::window::Color(14, 14, 14, 255)
        );
        assert_eq!(
            backdrop(tauri::Theme::Light),
            tauri::window::Color(245, 245, 245, 255)
        );
        for theme in [tauri::Theme::Dark, tauri::Theme::Light] {
            assert_ne!(backdrop(theme), tauri::window::Color(255, 255, 255, 255));
        }
    }

    #[test]
    fn ctrl_plus_and_minus_zoom_the_main_window_within_three_steps() {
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
