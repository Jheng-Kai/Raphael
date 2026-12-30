#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use serde::Serialize;

#[cfg(target_os = "macos")]
pub use self::macos::watch;
#[cfg(windows)]
pub use self::windows::watch;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Fingers {
    pub down: bool,
}

fn tell(down: bool) {
    crate::commands::tell_main_window(crate::commands::MainEvent::Trackpad(Fingers { down }));
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::Fingers;
    use crate::commands::MainEvent;

    #[test]
    fn the_page_hears_whether_fingers_rest_on_the_trackpad() {
        assert_eq!(
            serde_json::to_value(MainEvent::Trackpad(Fingers { down: true })).unwrap(),
            json!({"type": "Trackpad", "down": true})
        );
    }
}
