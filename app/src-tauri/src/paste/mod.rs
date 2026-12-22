#[cfg(windows)]
mod clipboard;
#[cfg(target_os = "macos")]
mod macos;
mod turn;
#[cfg(windows)]
mod windows;

#[cfg(windows)]
pub use self::clipboard::copy_files as copy_clipboard_files;
#[cfg(windows)]
pub use self::clipboard::read_text as read_clipboard_text;
#[cfg(windows)]
pub use self::clipboard::sequence_number as clipboard_sequence_number;
#[cfg(target_os = "macos")]
pub use self::macos::MacPaster;
#[cfg(target_os = "macos")]
#[allow(unused_imports)]
pub(crate) use self::macos::describe_process;
pub(crate) use self::turn::restore_due;
#[cfg(windows)]
pub use self::windows::WindowsPaster;
#[cfg(windows)]
pub(crate) use self::windows::describe_process;

#[cfg(windows)]
pub type SystemPaster = WindowsPaster;
#[cfg(target_os = "macos")]
pub type SystemPaster = MacPaster;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::Instant;

#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub hwnd: isize,
    pub pid: u32,
    pub process_name: String,
    pub is_elevated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shortcut {
    CtrlV,
    CtrlShiftV,
    ShiftInsert,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum CopyShortcut {
    CtrlC,
    CtrlShiftC,
    CtrlInsert,
}

#[cfg_attr(not(windows), allow(dead_code))]
pub fn copy_shortcut_for(paste: Shortcut) -> CopyShortcut {
    match paste {
        Shortcut::CtrlV => CopyShortcut::CtrlC,
        Shortcut::CtrlShiftV => CopyShortcut::CtrlShiftC,
        Shortcut::ShiftInsert => CopyShortcut::CtrlInsert,
    }
}

pub const COPY_WAIT: std::time::Duration = std::time::Duration::from_millis(400);
pub const COPY_POLL: std::time::Duration = std::time::Duration::from_millis(10);

pub fn changed_within(
    before: u32,
    wait: std::time::Duration,
    poll: std::time::Duration,
    mut sequence: impl FnMut() -> u32,
    mut pause: impl FnMut(std::time::Duration),
) -> bool {
    let polls = (wait.as_millis() / poll.as_millis().max(1)).max(1);
    for _ in 0..polls {
        if sequence() != before {
            return true;
        }
        pause(poll);
    }
    sequence() != before
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CopyReason {
    Elevated,
    FocusChanged,
    NoTarget,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    NoPermission,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Paste(Shortcut),
    CopyOnly(CopyReason),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PasteOutcome {
    Pasted,
    CopiedOnly(CopyReason),
}

static DELIVERY_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub struct PasteReceipt {
    pub(crate) sequence: u64,
    pub(crate) started: Instant,
    pub(crate) read: Option<mpsc::Receiver<()>>,
    #[cfg(windows)]
    pub(crate) input: Option<handy_keys::InputCheckpoint>,
}

impl PasteReceipt {
    pub(crate) fn new() -> Self {
        Self {
            sequence: DELIVERY_SEQUENCE.fetch_add(1, Ordering::SeqCst) + 1,
            started: Instant::now(),
            read: None,
            #[cfg(windows)]
            input: None,
        }
    }

    pub(crate) fn until_read(&mut self) -> mpsc::Sender<()> {
        let (over, read) = mpsc::channel();
        self.read = Some(read);
        over
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Selection {
    Text(String),
    Nothing,
    Refused(CopyReason),
    Failed,
}

pub struct PasteDelivery {
    pub outcome: PasteOutcome,
    pub receipt: Option<PasteReceipt>,
}

pub fn decide(at_stop: Option<&Target>, now: Option<&Target>, self_elevated: bool) -> Decision {
    let Some(target) = at_stop else {
        return Decision::CopyOnly(CopyReason::NoTarget);
    };
    if now.is_none_or(|now| now.hwnd != target.hwnd) {
        return Decision::CopyOnly(CopyReason::FocusChanged);
    }
    if target.is_elevated && !self_elevated {
        return Decision::CopyOnly(CopyReason::Elevated);
    }
    Decision::Paste(shortcut_for(&target.process_name))
}

const CTRL_SHIFT_V_PROGRAMS: [&str; 9] = [
    "windowsterminal.exe",
    "wt.exe",
    "openconsole.exe",
    "conhost.exe",
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "wezterm-gui.exe",
    "alacritty.exe",
];

pub fn shortcut_for(process_name: &str) -> Shortcut {
    if process_name.eq_ignore_ascii_case("mintty.exe") {
        Shortcut::ShiftInsert
    } else if CTRL_SHIFT_V_PROGRAMS
        .iter()
        .any(|name| process_name.eq_ignore_ascii_case(name))
    {
        Shortcut::CtrlShiftV
    } else {
        Shortcut::CtrlV
    }
}

pub trait Paster: Send + Sync + 'static {
    fn foreground(&self) -> Option<Target>;

    fn deliver(&self, text: &str, at_stop: Option<&Target>) -> PasteOutcome;

    fn deliver_with_receipt(&self, text: &str, at_stop: Option<&Target>) -> PasteDelivery {
        let receipt = PasteReceipt::new();
        let outcome = self.deliver(text, at_stop);
        PasteDelivery {
            outcome,
            receipt: (outcome == PasteOutcome::Pasted).then_some(receipt),
        }
    }

    fn copy_selection(&self, at_key: Option<&Target>) -> Selection;

    fn refocus(&self, target: &Target) -> bool {
        let _ = target;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(hwnd: isize, name: &str, elevated: bool) -> Target {
        Target {
            hwnd,
            pid: 1,
            process_name: name.into(),
            is_elevated: elevated,
        }
    }

    #[test]
    fn pastes_into_same_window() {
        assert_eq!(
            decide(
                Some(&t(1, "notepad.exe", false)),
                Some(&t(1, "notepad.exe", false)),
                false
            ),
            Decision::Paste(Shortcut::CtrlV)
        );
    }

    #[test]
    fn a_program_copies_with_the_partner_of_its_paste_chord() {
        for (name, copy) in [
            ("notepad.exe", CopyShortcut::CtrlC),
            ("Code.exe", CopyShortcut::CtrlC),
            ("WindowsTerminal.exe", CopyShortcut::CtrlShiftC),
            ("powershell.exe", CopyShortcut::CtrlShiftC),
            ("cmd.exe", CopyShortcut::CtrlShiftC),
            ("mintty.exe", CopyShortcut::CtrlInsert),
        ] {
            assert_eq!(copy_shortcut_for(shortcut_for(name)), copy, "{name}");
        }
    }

    #[test]
    fn a_copy_that_changes_the_clipboard_is_seen_at_once() {
        let mut calls = 0;
        let mut pauses = 0;
        let seen = changed_within(
            7,
            COPY_WAIT,
            COPY_POLL,
            || {
                calls += 1;
                if calls > 3 { 8 } else { 7 }
            },
            |_| pauses += 1,
        );
        assert!(seen);
        assert_eq!(pauses, 3, "it stopped waiting when the number moved");
    }

    #[test]
    fn a_copy_that_leaves_the_sequence_number_is_nothing_after_about_400_ms() {
        let mut waited = std::time::Duration::ZERO;
        let seen = changed_within(7, COPY_WAIT, COPY_POLL, || 7, |step| waited += step);
        assert!(!seen);
        assert_eq!(waited, COPY_WAIT);
    }

    #[test]
    fn focus_change_copies_only() {
        assert_eq!(
            decide(
                Some(&t(1, "notepad.exe", false)),
                Some(&t(2, "chrome.exe", false)),
                false
            ),
            Decision::CopyOnly(CopyReason::FocusChanged)
        );
        assert_eq!(
            decide(Some(&t(1, "notepad.exe", false)), None, false),
            Decision::CopyOnly(CopyReason::FocusChanged)
        );
    }

    #[test]
    fn elevated_target_copies_only_unless_we_are_elevated() {
        let admin = t(1, "powershell.exe", true);
        assert_eq!(
            decide(Some(&admin), Some(&admin), false),
            Decision::CopyOnly(CopyReason::Elevated)
        );
        assert_eq!(
            decide(Some(&admin), Some(&admin), true),
            Decision::Paste(Shortcut::CtrlShiftV)
        );
    }

    #[test]
    fn no_target_copies_only() {
        assert_eq!(
            decide(None, None, false),
            Decision::CopyOnly(CopyReason::NoTarget)
        );
    }

    #[test]
    fn terminal_shortcuts() {
        assert_eq!(shortcut_for("WindowsTerminal.exe"), Shortcut::CtrlShiftV);
        assert_eq!(shortcut_for("mintty.exe"), Shortcut::ShiftInsert);
        assert_eq!(shortcut_for("Code.exe"), Shortcut::CtrlV);
    }

    #[test]
    fn every_listed_terminal_pastes_with_ctrl_shift_v() {
        for name in [
            "windowsterminal.exe",
            "wt.exe",
            "openconsole.exe",
            "conhost.exe",
            "cmd.exe",
            "powershell.exe",
            "pwsh.exe",
            "wezterm-gui.exe",
            "alacritty.exe",
            "PWSH.EXE",
        ] {
            assert_eq!(shortcut_for(name), Shortcut::CtrlShiftV, "{name}");
        }
        assert_eq!(shortcut_for("MinTTY.exe"), Shortcut::ShiftInsert);
    }

    #[test]
    fn a_focus_change_is_reported_before_elevation() {
        assert_eq!(
            decide(
                Some(&t(1, "powershell.exe", true)),
                Some(&t(2, "notepad.exe", false)),
                false
            ),
            Decision::CopyOnly(CopyReason::FocusChanged)
        );
    }
}
