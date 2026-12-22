use std::process::Command;
use std::thread;
use std::time::Duration;

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use objc2_foundation::{NSProcessInfo, NSString};

use super::{ax, guide};
use crate::permission_guide::Needed;

const PANE: &str = "x-apple.systempreferences:";
const LOOK: Duration = Duration::from_millis(250);
const LOOKS: u32 = 60;
const LABELS: &str = "/System/Library/ExtensionKit/Extensions/SecurityPrivacyExtension.appex/Contents/Resources/Localizable.loctable";
const FIRST_SILENT: isize = 27;

pub fn open(link: &str) -> Result<(), String> {
    let closed = link.starts_with(PANE) && guide::settings_pid().is_none();
    launch(link)?;
    if closed {
        let link = link.to_owned();
        thread::spawn(move || {
            let shown = || guide::settings_pid().is_some_and(|pid| !guide::windows(pid).is_empty());
            if comes_up(shown, || thread::sleep(LOOK))
                && let Err(err) = launch(&link)
            {
                log::warn!("System Settings did not get its link again: {err}");
            }
        });
    }
    Ok(())
}

fn launch(link: &str) -> Result<(), String> {
    Command::new("/usr/bin/open")
        .arg("--")
        .arg(link)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string())
}

fn comes_up(shown: impl Fn() -> bool, wait: impl Fn()) -> bool {
    (0..LOOKS).any(|_| {
        wait();
        shown()
    })
}

pub fn needed() -> Option<Needed> {
    if ax::trusted(false) {
        return None;
    }
    let major = NSProcessInfo::processInfo()
        .operatingSystemVersion()
        .majorVersion;
    Some(described(label, ax::every_app().is_some(), major))
}

fn described(label: impl Fn(&str) -> Option<String>, by_app: bool, major: isize) -> Needed {
    let named = |key, english: &str| label(key).unwrap_or_else(|| english.to_owned());
    let list = if by_app {
        "System & App Protection Override"
    } else {
        "Accessibility"
    };
    Needed {
        list: named("ACCESSIBILITY", list),
        full: by_app.then(|| named("ACCESSIBILITY_ADD_BYPASS", "Override System Protections")),
        asks: major < FIRST_SILENT,
    }
}

fn label(key: &str) -> Option<String> {
    autoreleasepool(|_| {
        let words: Retained<AnyObject> = unsafe {
            let table: Option<Retained<AnyObject>> = msg_send![
                class!(NSDictionary),
                dictionaryWithContentsOfFile: &*NSString::from_str(LABELS)
            ];
            let table = table?;
            let languages: Retained<AnyObject> = msg_send![&*table, allKeys];
            let wanted: Retained<AnyObject> = msg_send![class!(NSLocale), preferredLanguages];
            let best: Retained<AnyObject> = msg_send![
                class!(NSBundle),
                preferredLocalizationsFromArray: &*languages,
                forPreferences: &*wanted
            ];
            let language: Option<Retained<AnyObject>> = msg_send![&*best, firstObject];
            let words: Option<Retained<AnyObject>> = msg_send![&*table, objectForKey: &*language?];
            words?
        };
        let word: Option<Retained<AnyObject>> =
            unsafe { msg_send![&*words, objectForKey: &*NSString::from_str(key)] };
        word?
            .downcast::<NSString>()
            .ok()
            .map(|word| word.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn a_link_is_given_again_only_once_the_settings_window_is_there() {
        let looks = Cell::new(0);
        assert!(comes_up(|| looks.get() == 3, || looks.set(looks.get() + 1)));
        assert_eq!(looks.get(), 3);
        looks.set(0);
        assert!(!comes_up(|| false, || looks.set(looks.get() + 1)));
        assert_eq!(looks.get(), LOOKS);
    }

    #[test]
    fn the_permission_is_named_and_asked_for_as_each_macos_does() {
        let shown = |key: &str| Some(format!("<{key}>"));
        let before = described(shown, false, 26);
        assert_eq!(before.list, "<ACCESSIBILITY>");
        assert_eq!((before.full, before.asks), (None, true));
        let renamed = described(shown, false, 27);
        assert_eq!((renamed.full, renamed.asks), (None, false));
        let split = described(shown, true, 27);
        assert_eq!(split.full.as_deref(), Some("<ACCESSIBILITY_ADD_BYPASS>"));
        assert!(!split.asks);
    }

    #[test]
    fn names_that_cannot_be_read_are_macoss_english_ones() {
        assert_eq!(described(|_| None, false, 26).list, "Accessibility");
        let split = described(|_| None, true, 27);
        assert_eq!(split.list, "System & App Protection Override");
        assert_eq!(split.full.as_deref(), Some("Override System Protections"));
    }

    #[test]
    fn the_list_has_the_name_system_settings_shows_it_by() {
        let name = label("ACCESSIBILITY").expect("System Settings names its list");
        assert!(!name.trim().is_empty() && name != "ACCESSIBILITY", "{name}");
        assert_eq!(label("NOT_A_LABEL_OF_SYSTEM_SETTINGS"), None);
    }
}
