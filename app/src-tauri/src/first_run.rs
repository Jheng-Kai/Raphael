use crate::device_settings::DeviceStore;
use tauri::{AppHandle, Manager};

pub fn opens_at_start(args: &[String]) -> bool {
    !args.iter().any(|arg| arg == "--autostart")
}

pub fn shows_at_start(args: &[String], update_receipt: &str, version: &str) -> bool {
    opens_at_start(args) || update_receipt == version
}

async fn reveal_on_launch(
    args: &[String],
    store: &DeviceStore,
    version: &str,
    show: impl FnOnce() -> bool,
) {
    let receipt = store.lock().await.update_receipt.clone();
    if shows_at_start(args, &receipt, version) && show() && receipt == version {
        store.take_update_receipt(version).await;
    }
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        reveal_on_launch(
            &std::env::args().collect::<Vec<_>>(),
            &app.state::<DeviceStore>(),
            &app.package_info().version.to_string(),
            || {
                crate::show_main_window(&app);
                app.get_webview_window(crate::MAIN_WINDOW)
                    .is_some_and(|window| window.is_visible().unwrap_or(false))
            },
        )
        .await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_installed_version_reveals_only_its_first_hidden_launch() {
        use crate::device_settings::DeviceSettings;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("device.json");
        let settings = DeviceSettings {
            update_receipt: "2.0.1".into(),
            ..Default::default()
        };
        settings.save(&path).unwrap();
        for (visible, should_show) in [(false, true), (true, true), (true, false)] {
            let mut attempted = false;
            let store = DeviceStore::new(path.clone(), DeviceSettings::load(&path));
            reveal_on_launch(&["--autostart".into()], &store, "2.0.1", || {
                attempted = true;
                visible
            })
            .await;
            assert_eq!(attempted, should_show);
        }
    }

    #[test]
    fn a_manual_launch_after_the_guide_shows_the_window() {
        assert!(opens_at_start(&["Raphael.exe".into()]));
    }

    #[test]
    fn a_manual_second_launch_uses_the_same_reveal_policy() {
        assert!(opens_at_start(&["Raphael.exe".into(), "--manual".into()]));
    }

    #[test]
    fn initial_and_second_autostart_launches_stay_hidden() {
        assert!(!opens_at_start(&[
            "Raphael.exe".into(),
            "--autostart".into()
        ]));
        assert!(!opens_at_start(&["--autostart".into()]));
    }

    #[test]
    fn the_start_after_an_installed_update_shows_the_window_even_from_a_hidden_sign_in_start() {
        let at_sign_in = ["Raphael.exe".to_string(), "--autostart".into()];
        assert!(shows_at_start(&at_sign_in, "2.26.0", "2.26.0"));
        assert!(!shows_at_start(&at_sign_in, "", "2.26.0"));
        assert!(!shows_at_start(&at_sign_in, "2.26.0", "2.25.0"));
        assert!(shows_at_start(&["Raphael.exe".into()], "", "2.26.0"));
    }

    #[test]
    fn only_the_explicit_autostart_argument_changes_visibility() {
        assert!(opens_at_start(&[]));
        assert!(opens_at_start(&["C:/--autostart/Raphael.exe".into()]));
    }
}
