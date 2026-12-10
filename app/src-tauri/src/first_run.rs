use tauri::AppHandle;

pub fn opens_at_start(args: &[String]) -> bool {
    !args.iter().any(|arg| arg == "--autostart")
}

pub fn shows_at_start(args: &[String], update_receipt: &str, version: &str) -> bool {
    opens_at_start(args) || update_receipt == version
}

pub fn start(app: &AppHandle, update_receipt: &str) {
    let version = app.package_info().version.to_string();
    if !shows_at_start(
        &std::env::args().collect::<Vec<_>>(),
        update_receipt,
        &version,
    ) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        crate::show_main_window(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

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
