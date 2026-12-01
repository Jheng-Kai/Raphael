use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use super::{
    COPY_POLL, COPY_WAIT, CopyReason, Decision, PasteDelivery, PasteOutcome, PasteReceipt, Paster,
    Selection, Target, changed_within, decide,
};
use crate::macos::pasteboard::{self, Session};
use crate::macos::{ax, keys, permissions, workspace};

const CHORD_HOLD: Duration = Duration::from_millis(40);

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

#[derive(Default)]
pub struct MacPaster;

impl MacPaster {
    pub fn new() -> Self {
        Self
    }
}

impl Paster for MacPaster {
    fn foreground(&self) -> Option<Target> {
        foreground_target()
    }

    fn deliver(&self, text: &str, at_stop: Option<&Target>) -> PasteOutcome {
        self.deliver_with_receipt(text, at_stop).outcome
    }

    fn deliver_with_receipt(&self, text: &str, at_stop: Option<&Target>) -> PasteDelivery {
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
        let (text, target) = (text.to_owned(), at_stop.cloned());
        let worker = thread::Builder::new()
            .name("raphael-paste".to_owned())
            .spawn(move || paste(&text, target.as_ref()));
        let failure = match worker.map(thread::JoinHandle::join) {
            Ok(Ok(delivery)) => return delivery,
            Ok(Err(_)) => "the paste thread panicked".to_owned(),
            Err(e) => format!("could not start the paste thread: {e}"),
        };
        log::error!("paste: {failure}");
        PasteDelivery {
            outcome: outcome_of(decide(at_stop, foreground_target().as_ref(), false)),
            receipt: None,
        }
    }

    fn copy_selection(&self, at_key: Option<&Target>) -> Selection {
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
        let target = at_key.cloned();
        let worker = thread::Builder::new()
            .name("raphael-copy".to_owned())
            .spawn(move || copy(target.as_ref()));
        match worker.map(thread::JoinHandle::join) {
            Ok(Ok(selection)) => selection,
            Ok(Err(_)) => {
                log::error!("copy: the copy thread panicked");
                Selection::Failed
            }
            Err(e) => {
                log::error!("copy: could not start the copy thread: {e}");
                Selection::Failed
            }
        }
    }

    fn refocus(&self, target: &Target) -> bool {
        let activated = workspace::activate(target.pid as i32);
        if let Some(window) = window_of(target) {
            let _ = window.perform("AXRaise");
            let _ = window.set_bool("AXMain", true);
        }
        activated
    }
}

fn paste(text: &str, at_stop: Option<&Target>) -> PasteDelivery {
    let v = keys::key_for('v').unwrap_or(keys::code::ANSI_V);
    let trusted = permissions::accessibility(false);
    let session =
        Session::begin().and_then(|mut session| session.publish_text(text).map(|()| session));
    let decision = match decide(at_stop, foreground_target().as_ref(), false) {
        Decision::Paste(_) if !trusted => Decision::CopyOnly(CopyReason::NoPermission),
        decision => decision,
    };
    let session = match session {
        Ok(session) => session,
        Err(e) => {
            log::error!("paste: could not use the clipboard: {e}");
            return PasteDelivery {
                outcome: outcome_of(decision),
                receipt: None,
            };
        }
    };
    let receipt = match decision {
        Decision::Paste(_) => {
            let program = at_stop.map_or("", |target| target.process_name.as_str());
            log::info!("paste: ⌘V into {program}");
            let receipt = PasteReceipt::new();
            let chord_sent = keys::chord(&[keys::Modifier::Command], v, || {
                thread::sleep(CHORD_HOLD);
            });
            session.wait_and_restore(chord_sent);
            chord_sent.then_some(receipt)
        }
        Decision::CopyOnly(reason) => {
            log::info!("paste: not pasting ({reason:?}); the text stays on the clipboard");
            session.keep();
            None
        }
    };
    PasteDelivery {
        outcome: outcome_of(decision),
        receipt,
    }
}

fn copy(at_key: Option<&Target>) -> Selection {
    let c = keys::key_for('c').unwrap_or(keys::code::ANSI_C);
    if !permissions::accessibility(false) {
        log::info!("copy: not copying (no Accessibility permission)");
        return Selection::Refused(CopyReason::NoPermission);
    }
    let session = Session::begin();
    let count = || pasteboard::current_change_count() as u32;
    let before = count();
    if let Decision::CopyOnly(reason) = decide(at_key, foreground_target().as_ref(), false) {
        log::info!("copy: not copying ({reason:?})");
        return Selection::Refused(reason);
    }
    let session = match session {
        Ok(session) => session,
        Err(e) => {
            log::error!("copy: could not use the clipboard: {e}");
            return Selection::Failed;
        }
    };
    let program = at_key.map_or("", |target| target.process_name.as_str());
    log::info!("copy: ⌘C in {program}");
    if !keys::chord(&[keys::Modifier::Command], c, || thread::sleep(CHORD_HOLD)) {
        return Selection::Failed;
    }
    if !changed_within(before, COPY_WAIT, COPY_POLL, count, thread::sleep) {
        log::info!("copy: the clipboard did not change; nothing is selected");
        return Selection::Nothing;
    }
    let text = pasteboard::text();
    session.restore();
    match text {
        Some(text) if !text.trim().is_empty() => {
            Selection::Text(text.replace("\r\n", "\n").replace('\r', "\n"))
        }
        _ => {
            log::info!("copy: the program copied no text");
            Selection::Nothing
        }
    }
}

fn outcome_of(decision: Decision) -> PasteOutcome {
    match decision {
        Decision::Paste(_) => PasteOutcome::Pasted,
        Decision::CopyOnly(reason) => PasteOutcome::CopiedOnly(reason),
    }
}

fn window_of(target: &Target) -> Option<ax::Element> {
    let app = ax::Element::application(target.pid as i32)?;
    app.elements("AXWindows")
        .into_iter()
        .find(|window| window.window_id().map(i64::from) == Some(target.hwnd as i64))
}

pub(crate) fn foreground_target() -> Option<Target> {
    let pid = workspace::frontmost_pid()?;
    if pid <= 0 {
        return None;
    }
    let hwnd = ax::focused_window(pid)
        .and_then(|window| window.window_id())
        .map_or(-(pid as isize), |id| id as isize);
    let process_name = describe_process(pid as u32).0;
    Some(Target {
        hwnd,
        pid: pid as u32,
        process_name,
        is_elevated: false,
    })
}

pub(crate) fn describe_process(pid: u32) -> (String, bool) {
    let id = workspace::app(pid as i32)
        .map(|app| app.id)
        .unwrap_or_default();
    (id, false)
}

#[cfg(test)]
mod tests {
    #[test]
    fn what_can_wait_comes_before_the_last_focus_check() {
        let source = include_str!("macos.rs");
        for (function, key) in [
            ("fn paste(", "keys::key_for('v')"),
            ("fn copy(", "keys::key_for('c')"),
        ] {
            let body = &source[source.find(function).unwrap()..];
            let body = &body[..body.find("\n}\n").unwrap()];
            let at = |needle: &str| {
                body.find(needle)
                    .unwrap_or_else(|| panic!("{function}: {needle}"))
            };
            let decided = at("decide(");
            assert!(
                at(key) < decided,
                "{function}: the key is found before the focus check"
            );
            assert!(
                at("Session::begin()") < decided,
                "{function}: the pasteboard is taken before the focus check"
            );
            assert_eq!(
                body.matches("keys::key_for(").count(),
                1,
                "{function}: one reading of the layout"
            );
        }
    }
}
