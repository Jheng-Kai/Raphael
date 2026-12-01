//! Adapted from Handy (MIT); see app/scripts/release-licenses.

use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, HANDLE, HWND};
use windows::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, MapVirtualKeyW, SendInput,
    VIRTUAL_KEY, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_RCONTROL, VK_RMENU, VK_RSHIFT,
    VK_RWIN,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
};
use windows::core::{HRESULT, Owned, PWSTR};

use super::clipboard::{self, ClipboardSession};
use super::{
    COPY_POLL, COPY_WAIT, CopyShortcut, Decision, PasteDelivery, PasteOutcome, PasteReceipt,
    Paster, Selection, Shortcut, Target, changed_within, copy_shortcut_for, decide,
};

const CHORD_HOLD: Duration = Duration::from_millis(100);

const MODIFIERS: [(VIRTUAL_KEY, bool); 8] = [
    (VK_LSHIFT, false),
    (VK_RSHIFT, false),
    (VK_LCONTROL, false),
    (VK_RCONTROL, true),
    (VK_LMENU, false),
    (VK_RMENU, true),
    (VK_LWIN, true),
    (VK_RWIN, true),
];

const VK_MASK: VIRTUAL_KEY = VIRTUAL_KEY(0xE8);

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

pub struct WindowsPaster {
    self_elevated: bool,
}

impl WindowsPaster {
    pub fn new() -> Self {
        let self_elevated = process_is_elevated(unsafe { GetCurrentProcess() }).unwrap_or(false);
        Self { self_elevated }
    }
}

impl Default for WindowsPaster {
    fn default() -> Self {
        Self::new()
    }
}

impl Paster for WindowsPaster {
    fn foreground(&self) -> Option<Target> {
        foreground_target()
    }

    fn deliver(&self, text: &str, at_stop: Option<&Target>) -> PasteOutcome {
        self.deliver_with_receipt(text, at_stop).outcome
    }

    fn deliver_with_receipt(&self, text: &str, at_stop: Option<&Target>) -> PasteDelivery {
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
        let (text, target, self_elevated) = (text.to_owned(), at_stop.cloned(), self.self_elevated);
        let worker = thread::Builder::new()
            .name("raphael-paste".to_owned())
            .spawn(move || paste(&text, target.as_ref(), self_elevated));
        let failure = match worker.map(thread::JoinHandle::join) {
            Ok(Ok(outcome)) => return outcome,
            Ok(Err(_)) => "the paste thread panicked".to_owned(),
            Err(e) => format!("could not start the paste thread: {e}"),
        };
        log::error!("paste: {failure}");
        PasteDelivery {
            outcome: outcome_of(decide(at_stop, foreground_target().as_ref(), self_elevated)),
            receipt: None,
        }
    }

    fn copy_selection(&self, at_key: Option<&Target>) -> Selection {
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
        let (target, self_elevated) = (at_key.cloned(), self.self_elevated);
        let worker = thread::Builder::new()
            .name("raphael-copy".to_owned())
            .spawn(move || copy(target.as_ref(), self_elevated));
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
        let hwnd = HWND(target.hwnd as *mut core::ffi::c_void);
        unsafe { SetForegroundWindow(hwnd) }.as_bool()
    }
}

fn paste(text: &str, at_stop: Option<&Target>, self_elevated: bool) -> PasteDelivery {
    let session = ClipboardSession::begin()
        .and_then(|mut session| session.publish_text(text).map(|()| session));
    let decision = decide(at_stop, foreground_target().as_ref(), self_elevated);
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
        Decision::Paste(shortcut) => {
            let program = at_stop.map_or("", |target| target.process_name.as_str());
            log::info!("paste: {shortcut:?} into {program}");
            release_held_modifiers();
            let mut receipt = PasteReceipt::new();
            receipt.input = at_stop.and_then(|target| handy_keys::input_checkpoint(target.hwnd));
            if let Some(input) = &receipt.input {
                receipt.started = input.started();
            }
            let chord_sent = send_chord(shortcut, || session.pump_for(CHORD_HOLD));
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

fn copy(at_key: Option<&Target>, self_elevated: bool) -> Selection {
    let shortcut = match decide(at_key, foreground_target().as_ref(), self_elevated) {
        Decision::Paste(shortcut) => copy_shortcut_for(shortcut),
        Decision::CopyOnly(reason) => {
            log::info!("copy: not copying ({reason:?})");
            return Selection::Refused(reason);
        }
    };
    let session = match ClipboardSession::begin() {
        Ok(session) => session,
        Err(e) => {
            log::error!("copy: could not use the clipboard: {e}");
            return Selection::Failed;
        }
    };
    let before = clipboard::sequence_number();
    let program = at_key.map_or("", |target| target.process_name.as_str());
    log::info!("copy: {shortcut:?} in {program}");
    release_held_modifiers();
    if !send_copy_chord(shortcut) {
        return Selection::Failed;
    }
    let copied = changed_within(
        before,
        COPY_WAIT,
        COPY_POLL,
        clipboard::sequence_number,
        thread::sleep,
    );
    if !copied {
        log::info!("copy: the clipboard did not change; nothing is selected");
        return Selection::Nothing;
    }
    let text = session.read_text();
    if let Err(e) = session.restore() {
        log::warn!("copy: could not put the clipboard back: {e}");
    }
    match text {
        Ok(Some(text)) if !text.trim().is_empty() => Selection::Text(text),
        Ok(_) => {
            log::info!("copy: the program copied no text");
            Selection::Nothing
        }
        Err(e) => {
            log::error!("copy: could not read what was copied: {e}");
            Selection::Failed
        }
    }
}

fn outcome_of(decision: Decision) -> PasteOutcome {
    match decision {
        Decision::Paste(_) => PasteOutcome::Pasted,
        Decision::CopyOnly(reason) => PasteOutcome::CopiedOnly(reason),
    }
}

fn send_chord(shortcut: Shortcut, hold: impl FnOnce()) -> bool {
    let (modifiers, key): (&[Key], Key) = match shortcut {
        Shortcut::CtrlV => (&[Key::Control], Key::V),
        Shortcut::CtrlShiftV => (&[Key::Control, Key::Shift], Key::V),
        Shortcut::ShiftInsert => (&[Key::Shift], Key::Insert),
    };
    send_keys(modifiers, key, &format!("{shortcut:?}"), hold)
}

fn send_copy_chord(shortcut: CopyShortcut) -> bool {
    let (modifiers, key): (&[Key], Key) = match shortcut {
        CopyShortcut::CtrlC => (&[Key::Control], Key::C),
        CopyShortcut::CtrlShiftC => (&[Key::Control, Key::Shift], Key::C),
        CopyShortcut::CtrlInsert => (&[Key::Control], Key::Insert),
    };
    send_keys(modifiers, key, &format!("{shortcut:?}"), || {})
}

fn send_keys(modifiers: &[Key], key: Key, what: &str, hold: impl FnOnce()) -> bool {
    let mut enigo = match Enigo::new(&Settings {
        windows_dw_extra_info: Some(handy_keys::RAPHAEL_INPUT_MARKER),
        ..Settings::default()
    }) {
        Ok(enigo) => enigo,
        Err(e) => {
            log::error!("paste: could not send keys: {e}");
            return false;
        }
    };
    let mut pressed = 0;
    for &modifier in modifiers {
        if let Err(e) = enigo.key(modifier, Direction::Press) {
            log::error!("paste: could not press {modifier:?}: {e}");
            break;
        }
        pressed += 1;
    }
    let mut clicked = false;
    if pressed == modifiers.len() {
        match enigo.key(key, Direction::Click) {
            Ok(()) => {
                clicked = true;
                hold();
            }
            Err(e) => log::error!("paste: could not send {what}: {e}"),
        }
    }
    for &modifier in modifiers[..pressed].iter().rev() {
        if let Err(e) = enigo.key(modifier, Direction::Release) {
            log::error!("paste: could not release {modifier:?}: {e}");
        }
    }
    clicked
}

fn release_held_modifiers() {
    let held: Vec<(VIRTUAL_KEY, bool)> = MODIFIERS
        .into_iter()
        .filter(|(vk, _)| unsafe { GetAsyncKeyState(i32::from(vk.0)) } < 0)
        .collect();
    if held.is_empty() {
        return;
    }
    let mut inputs = Vec::new();
    if held
        .iter()
        .any(|(vk, _)| [VK_LMENU, VK_RMENU, VK_LWIN, VK_RWIN].contains(vk))
    {
        inputs.push(key_event(VK_MASK, false, false));
        inputs.push(key_event(VK_MASK, false, true));
    }
    inputs.extend(
        held.iter()
            .map(|&(vk, extended)| key_event(vk, extended, true)),
    );
    let sent = unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        log::warn!("paste: could not release the modifier keys the user holds");
    }
}

fn key_event(vk: VIRTUAL_KEY, extended: bool, up: bool) -> INPUT {
    let mut flags = KEYBD_EVENT_FLAGS::default();
    if extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    let scan = unsafe { MapVirtualKeyW(u32::from(vk.0), MAPVK_VK_TO_VSC) } as u16;
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: handy_keys::RAPHAEL_INPUT_MARKER,
            },
        },
    }
}

fn foreground_target() -> Option<Target> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.is_invalid() {
        return None;
    }
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
    if pid == 0 {
        return None;
    }
    let (process_name, is_elevated) = describe_process(pid);
    Some(Target {
        hwnd: hwnd.0 as isize,
        pid,
        process_name,
        is_elevated,
    })
}

pub(crate) fn describe_process(pid: u32) -> (String, bool) {
    let access_denied = HRESULT::from_win32(ERROR_ACCESS_DENIED.0);
    let process = match unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) } {
        Ok(handle) => unsafe { Owned::new(handle) },
        Err(e) if e.code() == access_denied => return (String::new(), true),
        Err(e) => {
            log::warn!("paste: could not look at process {pid}: {e}");
            return (String::new(), false);
        }
    };
    let name = image_file_name(*process).unwrap_or_default();
    let elevated = process_is_elevated(*process).unwrap_or_else(|e| e.code() == access_denied);
    (name, elevated)
}

fn image_file_name(process: HANDLE) -> Option<String> {
    let mut path = vec![0u16; 32_768];
    let mut len = path.len() as u32;
    unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut len,
        )
    }
    .ok()?;
    let path = String::from_utf16_lossy(&path[..len as usize]);
    path.rsplit('\\').next().map(str::to_owned)
}

fn process_is_elevated(process: HANDLE) -> windows::core::Result<bool> {
    let mut token = HANDLE::default();
    let mut elevation = TOKEN_ELEVATION::default();
    let mut len = 0;
    unsafe {
        OpenProcessToken(process, TOKEN_QUERY, &mut token)?;
        let token = Owned::new(token);
        GetTokenInformation(
            *token,
            TokenElevation,
            Some((&raw mut elevation).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        )?;
    }
    Ok(elevation.TokenIsElevated != 0)
}
