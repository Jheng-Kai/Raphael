use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use handy_keys::{
    EditCancellation, EditEvent, EditObservation, observe_edits, observe_terminal_edits,
};
use windows::Win32::Foundation::{E_INVALIDARG, E_POINTER, HWND};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
    SAFEARRAY,
};
use windows::Win32::System::Ole::{
    SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetElement, SafeArrayGetElemsize,
    SafeArrayGetLBound, SafeArrayGetUBound, SafeArrayGetVartype,
};
use windows::Win32::System::Variant::VT_I4;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationCacheRequest,
    IUIAutomationElement, IUIAutomationFocusChangedEventHandler,
    IUIAutomationFocusChangedEventHandler_Impl, IUIAutomationTextPattern, IUIAutomationTextRange,
    IUIAutomationValuePattern, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start,
    TextUnit_Character, UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_IsPasswordPropertyId,
    UIA_TextControlTypeId, UIA_TextPatternId, UIA_ValuePatternId,
};
use windows::Win32::UI::WindowsAndMessaging::{
    ES_MULTILINE, GWL_STYLE, GetClassNameW, GetForegroundWindow, GetWindowLongW,
};
use windows::core::{Interface, Ref, implement};

use super::apps::{AppKind, classify, editor_id, needs_accessibility_hint};
use super::keystrokes::{EnterKey, Keystrokes};
use super::terminal::{TerminalDecision, TerminalTracker, collapsed_pastes};
use super::{
    FieldId, FieldProbe, Focus, LimitReason, Revision, Snapshot, Tracker, WatchScope, WatchedField,
    held_read, report_limited,
};
use crate::paste::Target;

const MAX_CHARS: usize = 20_000;
const MAX_ANCESTORS: usize = 128;
const _: () = assert!(MAX_ANCESTORS > 36 * 2);
const CALL_TIMEOUT_MS: u32 = 500;
static CODE_HINT_LOGGED: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ClientClass {
    Modern,
    Original,
}

fn create_in_order<T, E>(
    modern: impl FnOnce() -> Result<T, E>,
    original: impl FnOnce() -> Result<T, E>,
) -> Result<(T, ClientClass), E> {
    match modern() {
        Ok(client) => Ok((client, ClientClass::Modern)),
        Err(_) => original().map(|client| (client, ClientClass::Original)),
    }
}

fn hresult<T>(result: &windows::core::Result<T>) -> String {
    match result {
        Ok(_) => "ok".to_owned(),
        Err(error) => format!("0x{:08X}", error.code().0 as u32),
    }
}

fn create_client() -> Option<IUIAutomation> {
    let modern = || {
        unsafe { CoCreateInstance::<_, IUIAutomation>(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }
            .inspect_err(|error| {
                log::info!(
                    "learn: CUIAutomation8 unavailable (hresult: 0x{:08X})",
                    error.code().0 as u32
                );
            })
    };
    let original = || unsafe {
        CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
    };
    let (automation, class) = create_in_order(modern, original)
        .inspect_err(|error| {
            log::info!(
                "learn: UI Automation client unavailable (hresult: 0x{:08X})",
                error.code().0 as u32
            );
        })
        .ok()?;
    apply_timeouts(&automation, class);
    Some(automation)
}

fn apply_timeouts(automation: &IUIAutomation, class: ClientClass) {
    let client = match automation.cast::<IUIAutomation2>() {
        Ok(client) => client,
        Err(error) => {
            log::info!(
                "learn: UI Automation timeouts unavailable (client: {class:?}, hresult: 0x{:08X})",
                error.code().0 as u32
            );
            return;
        }
    };
    let (connection, transaction) = unsafe {
        (
            client.SetConnectionTimeout(CALL_TIMEOUT_MS),
            client.SetTransactionTimeout(CALL_TIMEOUT_MS),
        )
    };
    if connection.is_ok() && transaction.is_ok() {
        log::debug!("learn: UI Automation timeouts set ({CALL_TIMEOUT_MS} ms, client: {class:?})");
    } else {
        log::info!(
            "learn: UI Automation timeouts not set (client: {class:?}, connection: {}, transaction: {})",
            hresult(&connection),
            hresult(&transaction)
        );
    }
}

pub struct UiaProbe;

impl FieldProbe for UiaProbe {
    fn focused(&self, target: &Target) -> Option<Box<dyn WatchedField>> {
        self.after_paste(
            target,
            "",
            WatchScope {
                deadline: Instant::now() + Duration::from_secs(60),
                generation: Arc::new(std::sync::atomic::AtomicU64::new(0)),
                started: 0,
                input: None,
            },
        )
    }

    fn after_paste(
        &self,
        target: &Target,
        pasted: &str,
        scope: WatchScope,
    ) -> Option<Box<dyn WatchedField>> {
        if !scope.active() {
            return None;
        }
        let expires = scope.deadline;
        let _com = probe_step(Com::join(), "com_apartment")?;
        let automation = probe_step(create_client(), "automation_client")?;
        if foreground() != target.hwnd || !scope.active() {
            return probe_step(None, "target_changed_before_discovery");
        }
        let kind = refine_kind(classify(&target.process_name), window_class(target.hwnd));
        let mut field = discover_with_retries(&automation, target, pasted, &scope, kind)?;
        let subscribed = field.handler.is_some();
        if kind == AppKind::Terminal {
            if !subscribed
                || !field.paste_input_is_current()
                || !field.focus.input_observation_allowed()
            {
                return probe_step(None, "terminal_checkpoint_or_subscription");
            }
            field.set_observation(observe_terminal_edits(
                target.hwnd,
                expires.saturating_duration_since(Instant::now()),
            ));
            if field.observation.is_none()
                || !field.paste_input_is_current()
                || !field.still_focused()
            {
                return probe_step(None, "terminal_observer_unavailable_or_stale");
            }
        }
        field.initial = field.select_source();
        if field.initial.is_none()
            && field.hides_editor_text()
            && let Some(app) = editor_id(&target.process_name)
        {
            report_limited(app, LimitReason::AccessibilityOff);
        }
        if subscribed && !pasted.is_empty() && field.scope.active() {
            let remaining = expires.saturating_duration_since(Instant::now());
            if kind != AppKind::Terminal
                && matches!(field.mode, ReadMode::Pending)
                && field.keyboard_field
                && !field.retried
                && field.keys.is_some()
                && field.focus.input_observation_allowed()
                && field.paste_input_is_current()
            {
                field.set_observation(observe_edits(target.hwnd, remaining));
                if field.still_focused()
                    && field.paste_input_is_current()
                    && field.observation.is_some()
                {
                    field.mode = ReadMode::Keys;
                    field.initial = Some(pasted.to_owned());
                } else {
                    field.observation.take();
                }
            }
        }
        if !field.read_allowed() {
            return probe_step(None, "source_changed_during_discovery");
        }
        log::info!(
            "learn: field probe (sources: {}, keyboard: {}, terminal: {})",
            field.readers.len(),
            field.observation.is_some(),
            kind == AppKind::Terminal
        );
        Some(Box::new(field))
    }
}

struct Failure {
    stage: &'static str,
    retry: bool,
    detail: String,
}

impl Failure {
    fn stop(stage: &'static str) -> Self {
        Self {
            stage,
            retry: false,
            detail: String::new(),
        }
    }

    fn tree(stage: &'static str, error: Option<&windows::core::Error>) -> Self {
        Self {
            stage,
            retry: true,
            detail: error
                .map(|error| format!(", hresult: 0x{:08X}", error.code().0 as u32))
                .unwrap_or_default(),
        }
    }
}

fn focus_failure_may_clear(reason: &str, declared_password: Option<bool>) -> bool {
    match reason {
        "identity_mismatch_or_error" | "focused_element_error" | "focus_event" => true,
        "password_unknown_or_true" => declared_password.is_none(),
        _ => false,
    }
}

fn is_chromium_class(class: &str) -> bool {
    class.starts_with("Chrome_WidgetWin_")
}

fn refine_kind(kind: AppKind, class: Option<String>) -> AppKind {
    match kind {
        AppKind::Other if class.as_deref().is_some_and(is_chromium_class) => AppKind::Chromium,
        kind => kind,
    }
}

fn window_class(hwnd: isize) -> Option<String> {
    let mut class = [0u16; 64];
    let length = unsafe { GetClassNameW(HWND(hwnd as *mut _), &mut class) };
    let class = usize::try_from(length)
        .ok()
        .filter(|length| *length > 0)
        .and_then(|length| class.get(..length))?;
    Some(String::from_utf16_lossy(class))
}

fn tree_is_built_on_demand(kind: AppKind) -> bool {
    matches!(kind, AppKind::Chromium | AppKind::CodeEditor)
}

const DISCOVERY_WINDOW: Duration = Duration::from_secs(1);
const DISCOVERY_PAUSES: [Duration; 3] = [
    Duration::from_millis(150),
    Duration::from_millis(250),
    Duration::from_millis(350),
];

struct Retries {
    ends: Instant,
    used: usize,
}

impl Retries {
    fn new(now: Instant, deadline: Instant) -> Self {
        Self {
            ends: (now + DISCOVERY_WINDOW).min(deadline),
            used: 0,
        }
    }

    fn next(&mut self, now: Instant) -> Option<Duration> {
        let pause = *DISCOVERY_PAUSES.get(self.used)?;
        if now + pause > self.ends {
            return None;
        }
        self.used += 1;
        Some(pause)
    }
}

fn discovery_wanted(active: bool, target_in_front: bool, input_current: Option<bool>) -> bool {
    active && target_in_front && input_current != Some(false)
}

fn discover_with_retries(
    automation: &IUIAutomation,
    target: &Target,
    pasted: &str,
    scope: &WatchScope,
    kind: AppKind,
) -> Option<UiaField> {
    let mut retries = Retries::new(Instant::now(), scope.deadline);
    let mut attempt = 1;
    loop {
        let failure = match discover(automation, target, pasted, scope, kind) {
            Ok(mut field) => {
                field.retried = attempt > 1;
                return Some(field);
            }
            Err(failure) => failure,
        };
        let pause = (failure.retry && tree_is_built_on_demand(kind))
            .then(|| retries.next(Instant::now()))
            .flatten();
        let Some(pause) = pause else {
            log::info!(
                "learn: probe stopped (stage: {}{})",
                failure.stage,
                failure.detail
            );
            return None;
        };
        log::info!(
            "learn: discovery will be retried (attempt: {attempt}, stage: {}{})",
            failure.stage,
            failure.detail
        );
        std::thread::sleep(pause);
        attempt += 1;
        let wanted = discovery_wanted(
            scope.active(),
            foreground() == target.hwnd,
            scope.input.as_ref().map(|input| input.is_current()),
        );
        if !wanted {
            return probe_step(None, "target_changed_during_discovery");
        }
    }
}

fn discover(
    automation: &IUIAutomation,
    target: &Target,
    pasted: &str,
    scope: &WatchScope,
    kind: AppKind,
) -> Result<UiaField, Failure> {
    let root = unsafe { automation.ElementFromHandle(HWND(target.hwnd as *mut _)) }
        .map_err(|error| Failure::tree("target_root", Some(&error)))?;
    let focused = unsafe { automation.GetFocusedElement() }
        .map_err(|error| Failure::tree("focused_element", Some(&error)))?;
    let password = declared_password(&focused);
    if !safe_password_status(password) {
        let role = unsafe { focused.CurrentControlType() }
            .ok()
            .map(|role| role.0);
        return Err(Failure {
            stage: "password_status",
            retry: password.is_none(),
            detail: format!(", role: {role:?}, declared: {password:?}"),
        });
    }
    let keyboard_field = unsafe { focused.CurrentControlType() }
        .ok()
        .is_some_and(|role| keyboard_field_role(role.0));
    let readers = find_readers(
        automation,
        &root,
        &focused,
        scope,
        kind == AppKind::Terminal,
    )
    .ok_or_else(|| Failure::tree("focused_ancestry", None))?;
    if foreground() != target.hwnd || !scope.active() {
        return Err(Failure::stop("target_changed_after_discovery"));
    }
    let containers = container_ids(automation, &root, &focused);
    drop(root);
    let metadata = focus_element_metadata(&focused, target.pid);
    log::info!(
        "learn: initial focus metadata (role: {:?}, has_keyboard_focus: {:?}, target_process: {:?})",
        metadata.role,
        metadata.has_keyboard_focus,
        metadata.target_process
    );
    let identity = runtime_id(&focused);
    log::info!(
        "learn: focus identity (available: {}, hresult: {:?})",
        identity.is_ok(),
        identity
            .as_ref()
            .err()
            .map(|error| format!("0x{:08X}", error.code().0 as u32))
    );
    let enter = enter_key(kind, single_line_edit_box(&focused));
    let terminal_panel = kind == AppKind::CodeEditor
        && class_name(&focused).is_some_and(|class| is_terminal_panel_class(&class));
    let com = Com::join().ok_or_else(|| Failure::stop("com_apartment"))?;
    let focus = Arc::new(
        FocusWatch::new(identity.ok(), target.pid, target.hwnd).with_containers(containers),
    );
    let handler: IUIAutomationFocusChangedEventHandler = FocusChanged(focus.clone()).into();
    let subscribed = unsafe {
        automation.AddFocusChangedEventHandler(None::<&IUIAutomationCacheRequest>, &handler)
    }
    .is_ok();
    let field = UiaField {
        automation: automation.clone(),
        focused,
        readers,
        keyboard_field,
        hidden_input: false,
        collapsed_pastes: 0,
        terminal_edited: false,
        terminal_panel,
        retried: false,
        hwnd: target.hwnd,
        kind,
        scope: scope.clone(),
        pasted: pasted.to_owned(),
        mode: ReadMode::Pending,
        ended: false,
        initial: None,
        keys: Keystrokes::with_enter(pasted, enter),
        observation: None,
        focus,
        handler: subscribed.then_some(handler),
        _com: com,
    };
    if let Err(failure) = field.check_focus() {
        field.log_failed_focus_snapshot();
        return Err(Failure {
            stage: "focus_changed_after_subscription",
            retry: focus_failure_may_clear(failure.reason, failure.declared_password),
            detail: format!(
                ", reason: {}, final_recheck: {}, declared_password: {:?}, hresult: {:?}",
                failure.reason,
                failure.final_recheck,
                failure.declared_password,
                failure.hresult.map(|code| format!("0x{:08X}", code as u32))
            ),
        });
    }
    Ok(field)
}

fn probe_step<T>(value: Option<T>, stage: &'static str) -> Option<T> {
    if value.is_none() {
        log::info!("learn: probe stopped (stage: {stage})");
    }
    value
}

fn readable_role(role: i32, terminal: bool, focused: bool) -> bool {
    role == UIA_EditControlTypeId.0
        || role == UIA_DocumentControlTypeId.0
        || (terminal && focused && role == UIA_TextControlTypeId.0)
}

fn safe_password_status(password: Option<bool>) -> bool {
    password == Some(false)
}

fn poll_identity_matches(same: bool, stale_own: bool, original_focused: Option<bool>) -> bool {
    same || (stale_own && original_focused == Some(true))
}

fn keyboard_field_role(role: i32) -> bool {
    role == UIA_EditControlTypeId.0
}

fn all_sources_empty(empty: usize, filled: usize) -> bool {
    empty > 0 && filled == 0
}

fn editor_hides_text(
    kind: AppKind,
    keyboard_field: bool,
    all_sources_empty: bool,
    terminal_panel: bool,
    pasted: &str,
) -> bool {
    kind == AppKind::CodeEditor
        && keyboard_field
        && all_sources_empty
        && !terminal_panel
        && !pasted.trim().is_empty()
}

fn class_name(element: &IUIAutomationElement) -> Option<String> {
    unsafe { element.CurrentClassName() }
        .ok()
        .map(|name| name.to_string())
}

fn is_terminal_panel_class(class: &str) -> bool {
    class
        .split_whitespace()
        .any(|name| name.starts_with("xterm"))
}

fn enter_key(kind: AppKind, single_line: bool) -> EnterKey {
    if kind == AppKind::CodeEditor && !single_line {
        EnterKey::Invalidate
    } else {
        EnterKey::Submit
    }
}

fn is_single_line_edit(class: &str, style: u32) -> bool {
    class.eq_ignore_ascii_case("Edit") && style & ES_MULTILINE as u32 == 0
}

fn single_line_edit_box(element: &IUIAutomationElement) -> bool {
    unsafe {
        let Ok(hwnd) = element.CurrentNativeWindowHandle() else {
            return false;
        };
        if hwnd.0.is_null() {
            return false;
        }
        let mut class = [0u16; 32];
        let length = GetClassNameW(hwnd, &mut class);
        let Some(class) = usize::try_from(length)
            .ok()
            .and_then(|length| class.get(..length))
        else {
            return false;
        };
        is_single_line_edit(
            &String::from_utf16_lossy(class),
            GetWindowLongW(hwnd, GWL_STYLE) as u32,
        )
    }
}

fn declared_password(element: &IUIAutomationElement) -> Option<bool> {
    let value =
        unsafe { element.GetCurrentPropertyValueEx(UIA_IsPasswordPropertyId, true) }.ok()?;
    bool::try_from(&value).ok()
}

fn document_is_scoped(terminal: bool, focused: bool, child_range: bool) -> bool {
    terminal || focused || child_range
}

fn find_readers(
    automation: &IUIAutomation,
    root: &IUIAutomationElement,
    focused: &IUIAutomationElement,
    scope: &WatchScope,
    terminal: bool,
) -> Option<Vec<Reader>> {
    let walker = unsafe { automation.RawViewWalker() }.ok()?;
    let mut element = focused.clone();
    let mut readers = Vec::new();
    for _ in 0..MAX_ANCESTORS {
        if !scope.active()
            || !safe_password_status(
                unsafe { element.CurrentIsPassword() }
                    .ok()
                    .map(|b| b.as_bool()),
            )
        {
            return None;
        }
        let role = unsafe { element.CurrentControlType() }.ok()?.0;
        let same = unsafe { automation.CompareElements(&element, focused) }
            .ok()?
            .as_bool();
        if readable_role(role, terminal, same) {
            let mut value = unsafe {
                element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            }
            .ok();
            let mut text = unsafe {
                element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
            }
            .ok();
            let range = if !same && !terminal {
                text.as_ref()
                    .and_then(|t| unsafe { t.RangeFromChild(focused) }.ok())
            } else {
                None
            };
            if role == UIA_DocumentControlTypeId.0 && !same && !terminal {
                value = None;
            }
            if !document_is_scoped(
                terminal,
                same || role == UIA_EditControlTypeId.0,
                range.is_some(),
            ) {
                text = None;
            }
            if value.is_some() || text.is_some() {
                readers.push(Reader { value, text, range });
            }
        }
        if unsafe { automation.CompareElements(&element, root) }
            .ok()?
            .as_bool()
        {
            return Some(readers);
        }
        element = unsafe { walker.GetParentElement(&element) }.ok()?;
    }
    None
}

fn container_ids(
    automation: &IUIAutomation,
    root: &IUIAutomationElement,
    focused: &IUIAutomationElement,
) -> Vec<Vec<i32>> {
    let Ok(walker) = (unsafe { automation.RawViewWalker() }) else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    let mut element = focused.clone();
    for _ in 0..MAX_ANCESTORS {
        let at_root =
            unsafe { automation.CompareElements(&element, root) }.is_ok_and(|same| same.as_bool());
        if at_root {
            break;
        }
        let Ok(parent) = (unsafe { walker.GetParentElement(&element) }) else {
            break;
        };
        if let Ok(id) = runtime_id(&parent)
            && !id.is_empty()
        {
            ids.push(id);
        }
        element = parent;
    }
    ids
}

struct Reader {
    value: Option<IUIAutomationValuePattern>,
    text: Option<IUIAutomationTextPattern>,
    range: Option<IUIAutomationTextRange>,
}

impl Reader {
    fn read(&self, terminal: bool, scope: &WatchScope) -> Option<String> {
        if !scope.active() {
            return None;
        }
        if !terminal
            && let Some(value) = &self.value
            && let Ok(value) = unsafe { value.CurrentValue() }
        {
            let value = value.to_string();
            if !value.is_empty() || self.text.is_none() {
                let mut tail: Vec<_> = value.chars().rev().take(MAX_CHARS).collect();
                tail.reverse();
                return Some(tail.into_iter().collect());
            }
        }
        if !scope.active() {
            return None;
        }
        let text = self.text.as_ref()?;
        if let Some(range) = &self.range {
            if !scope.active() {
                return None;
            }
            return unsafe { range.GetText(MAX_CHARS as i32) }
                .ok()
                .map(|text| text.to_string());
        }
        let tail = unsafe { text.DocumentRange() }.ok()?;
        let bounded = unsafe {
            tail.MoveEndpointByRange(
                TextPatternRangeEndpoint_Start,
                &tail,
                TextPatternRangeEndpoint_End,
            )
            .and_then(|()| {
                tail.MoveEndpointByUnit(
                    TextPatternRangeEndpoint_Start,
                    TextUnit_Character,
                    -(MAX_CHARS as i32),
                )
            })
        };
        if bounded.is_ok()
            && scope.active()
            && let Ok(value) = unsafe { tail.GetText(MAX_CHARS as i32) }
        {
            return Some(value.to_string());
        }
        if terminal {
            let ranges = unsafe { text.GetVisibleRanges() }.ok()?;
            let count = unsafe { ranges.Length() }.ok()?.min(64);
            let mut out = String::new();
            for i in 0..count {
                if !scope.active() {
                    return None;
                }
                let range = unsafe { ranges.GetElement(i) }.ok()?;
                let left = MAX_CHARS.saturating_sub(out.chars().count());
                if left == 0 {
                    break;
                }
                if !scope.active() {
                    return None;
                }
                out.push_str(&unsafe { range.GetText(left as i32) }.ok()?.to_string());
            }
            return Some(out);
        }
        None
    }
}

enum ReadMode {
    Pending,
    Field(usize),
    Terminal {
        tracker: Box<TerminalTracker>,
        reader: usize,
    },
    Keys,
}

struct UiaField {
    automation: IUIAutomation,
    focused: IUIAutomationElement,
    readers: Vec<Reader>,
    keyboard_field: bool,
    hidden_input: bool,
    collapsed_pastes: usize,
    terminal_edited: bool,
    terminal_panel: bool,
    retried: bool,
    hwnd: isize,
    kind: AppKind,
    scope: WatchScope,
    pasted: String,
    mode: ReadMode,
    ended: bool,
    initial: Option<String>,
    keys: Option<Keystrokes>,
    observation: Option<EditObservation>,
    focus: Arc<FocusWatch>,
    handler: Option<IUIAutomationFocusChangedEventHandler>,
    _com: Com,
}

struct FocusFailure {
    reason: &'static str,
    final_recheck: bool,
    declared_password: Option<bool>,
    hresult: Option<i32>,
}

impl FocusFailure {
    fn new(reason: &'static str) -> Self {
        Self {
            reason,
            final_recheck: false,
            declared_password: None,
            hresult: None,
        }
    }
}

impl WatchedField for UiaField {
    fn identity(&self) -> Option<FieldId> {
        if matches!(self.mode, ReadMode::Field(_)) {
            self.focus.runtime_id.clone().map(FieldId::Runtime)
        } else {
            None
        }
    }

    fn read(&mut self) -> Snapshot {
        if let Some(initial) = self.initial.take() {
            return if self.scope.active() {
                Snapshot::Text(initial)
            } else {
                Snapshot::Left
            };
        }
        match &mut self.mode {
            ReadMode::Pending => self.read_pending(),
            ReadMode::Field(index) => {
                let index = *index;
                let moved = self.focus.left.swap(false, Ordering::SeqCst);
                let snapshot = held_read(
                    || self.held_focus(),
                    || self.readers.get(index)?.read(false, &self.scope),
                );
                if moved && matches!(&snapshot, Snapshot::Text(text) if !text.trim().is_empty()) {
                    Snapshot::Paused
                } else {
                    snapshot
                }
            }
            ReadMode::Terminal { reader, .. } => {
                let reader = *reader;
                self.read_terminal(reader)
            }
            ReadMode::Keys => self.read_keys(),
        }
    }

    fn revision(&self) -> Option<Option<Revision>> {
        match &self.mode {
            ReadMode::Terminal { tracker, .. } => Some(match self.keys.as_ref() {
                Some(keys) => keys.revision(),
                None => tracker.revision(),
            }),
            ReadMode::Keys => Some(self.keys.as_ref().and_then(Keystrokes::revision)),
            _ => None,
        }
    }

    fn submitted(&self) -> Option<bool> {
        match &self.mode {
            ReadMode::Terminal { tracker, .. } => Some(tracker.is_sent()),
            ReadMode::Keys => Some(self.keys.as_ref().is_some_and(Keystrokes::is_complete)),
            _ => None,
        }
    }
}

impl UiaField {
    fn set_observation(&mut self, observation: Option<EditObservation>) {
        self.observation =
            observation.filter(|observation| self.focus.attach(observation.cancellation()));
    }

    fn paste_input_is_current(&self) -> bool {
        self.scope
            .input
            .as_ref()
            .is_some_and(|input| input.is_current())
    }

    fn read_allowed(&mut self) -> bool {
        if self.ended || !self.still_focused() {
            self.ended = true;
            self.observation.take();
            return false;
        }
        if self.kind == AppKind::Terminal {
            let events = self
                .observation
                .as_mut()
                .map(EditObservation::drain)
                .unwrap_or_else(|| vec![EditEvent::Invalidated]);
            let stopped = ends_terminal(&events);
            for event in events {
                self.terminal_edited |= !matches!(event, EditEvent::Enter | EditEvent::Invalidated);
                if event == EditEvent::Resync {
                    self.keys.take();
                } else if let Some(keys) = &mut self.keys {
                    keys.apply(event);
                }
                if event == EditEvent::Invalidated
                    && let ReadMode::Terminal { tracker, .. } = &mut self.mode
                {
                    tracker.invalidate();
                }
            }
            if stopped {
                if let ReadMode::Terminal { tracker, .. } = &mut self.mode {
                    tracker.submitted();
                }
                self.ended = true;
                self.observation.take();
                return false;
            }
        }
        true
    }

    fn read_source(&mut self, index: usize) -> Option<String> {
        checked_read(self, Self::read_allowed, |field| {
            field
                .readers
                .get(index)?
                .read(field.kind == AppKind::Terminal, &field.scope)
        })
    }

    fn select_source(&mut self) -> Option<String> {
        checked_read(self, Self::read_allowed, |field| Some(field.pick_source())).flatten()
    }

    fn pick_source(&mut self) -> Option<String> {
        let terminal = self.kind == AppKind::Terminal;
        let (mut empty, mut filled) = (0, 0);
        for index in 0..self.readers.len() {
            let Some(text) = self
                .readers
                .get(index)
                .and_then(|reader| reader.read(terminal, &self.scope))
            else {
                continue;
            };
            if text.trim().is_empty() {
                empty += 1;
            } else {
                filled += 1;
            }
            if terminal {
                if let Some(tracker) = TerminalTracker::new(&text, &self.pasted) {
                    if !tracker.unambiguous() || collapsed_pastes(&text) > 0 {
                        self.keys.take();
                    }
                    let region = tracker.region().to_owned();
                    self.mode = ReadMode::Terminal {
                        tracker: Box::new(tracker),
                        reader: index,
                    };
                    return Some(region);
                }
                let count = collapsed_pastes(&text);
                if count > self.collapsed_pastes {
                    self.collapsed_pastes = count;
                    log::info!(
                        "learn: terminal paste collapsed (placeholders: {count}, pasted_characters: {}); post-submit echoes are not followed",
                        self.pasted.chars().count()
                    );
                }
            } else if Tracker::new(&text, &self.pasted).is_some() {
                self.mode = ReadMode::Field(index);
                self.observation.take();
                self.keys.take();
                return Some(text);
            }
        }
        self.hidden_input = all_sources_empty(empty, filled);
        if needs_accessibility_hint(self.kind) && !CODE_HINT_LOGGED.swap(true, Ordering::Relaxed) {
            log::info!(
                "learn: editor text unavailable; editor.accessibilitySupport=on may expose it; settings unchanged"
            );
        }
        None
    }

    fn hides_editor_text(&self) -> bool {
        editor_hides_text(
            self.kind,
            self.keyboard_field,
            self.hidden_input,
            self.terminal_panel,
            &self.pasted,
        )
    }

    fn read_pending(&mut self) -> Snapshot {
        let found = checked_read(self, Self::read_allowed, |field| {
            if let Ok(root) = unsafe {
                field
                    .automation
                    .ElementFromHandle(HWND(field.hwnd as *mut _))
            } && let Some(readers) = find_readers(
                &field.automation,
                &root,
                &field.focused,
                &field.scope,
                field.kind == AppKind::Terminal,
            ) {
                field.readers = readers;
            }
            Some(field.pick_source())
        });
        match found {
            Some(Some(text)) => Snapshot::Text(text),
            Some(None) => Snapshot::Text(String::new()),
            None => Snapshot::Left,
        }
    }

    fn read_terminal(&mut self, reader: usize) -> Snapshot {
        if !self.read_allowed() {
            return Snapshot::Left;
        }
        if let Some(keys) = &self.keys {
            if let Some(text) = keys.text() {
                return Snapshot::Text(text.to_owned());
            }
            if let ReadMode::Terminal { tracker, .. } = &mut self.mode {
                tracker.invalidate();
            }
            self.ended = true;
            self.observation.take();
            return Snapshot::Left;
        }
        let Some(text) = self.read_source(reader) else {
            return Snapshot::Left;
        };
        let ReadMode::Terminal { tracker, .. } = &mut self.mode else {
            return Snapshot::Left;
        };
        let edited = std::mem::take(&mut self.terminal_edited);
        let decision = if edited {
            tracker.observe_input(&text, true)
        } else {
            tracker.observe(&text)
        };
        if decision == TerminalDecision::Continue {
            Snapshot::Text(tracker.region().to_owned())
        } else {
            self.observation.take();
            Snapshot::Left
        }
    }

    fn read_keys(&mut self) -> Snapshot {
        if !self.read_allowed() {
            return Snapshot::Left;
        }
        if let Some(observation) = &mut self.observation {
            for event in observation.drain() {
                if let Some(keys) = &mut self.keys {
                    keys.apply(event);
                }
            }
        }
        let Some(keys) = &self.keys else {
            return Snapshot::Left;
        };
        let Some(text) = keys.text().map(str::to_owned) else {
            self.observation.take();
            return Snapshot::Left;
        };
        if keys.is_complete() {
            self.ended = true;
            self.observation.take();
        }
        Snapshot::Text(text)
    }

    fn still_focused(&self) -> bool {
        self.check_focus().is_ok()
    }

    fn held_focus(&self) -> Focus {
        match self.check_focus() {
            Ok(()) => Focus::Field,
            Err(failure)
                if failure.reason == "identity_mismatch_or_error"
                    && failure.hresult.is_none()
                    && safe_password_status(declared_password(&self.focused))
                    && self.focus_guard(true).is_ok() =>
            {
                Focus::SameWindow
            }
            Err(_) => Focus::Away,
        }
    }

    fn log_failed_focus_snapshot(&self) {
        let now = match unsafe { self.automation.GetFocusedElement() } {
            Ok(now) => now,
            Err(error) => {
                log::info!(
                    "learn: failed focus snapshot (focused_element: false, hresult: 0x{:08X})",
                    error.code().0 as u32
                );
                return;
            }
        };
        let metadata = focus_element_metadata(&now, self.focus.target_pid);
        let same_element = unsafe { self.automation.CompareElements(&now, &self.focused) }
            .map(|same| same.as_bool())
            .map_err(|error| error.code().0);
        let same_runtime_id = runtime_id(&now)
            .map(|current| {
                self.focus
                    .runtime_id
                    .as_ref()
                    .filter(|original| !original.is_empty())
                    .map(|original| original == &current)
            })
            .map_err(|error| error.code().0);
        log::info!(
            "learn: failed focus snapshot (focused_element: true, role: {:?}, has_keyboard_focus: {:?}, target_process: {:?}, same_element: {same_element:?}, same_runtime_id: {same_runtime_id:?})",
            metadata.role,
            metadata.has_keyboard_focus,
            metadata.target_process
        );
    }

    fn focus_guard(&self, final_recheck: bool) -> Result<(), FocusFailure> {
        let reason = if !self.scope.active() {
            "scope_cancelled"
        } else if self.focus.left.load(Ordering::SeqCst) {
            "focus_event"
        } else if foreground() != self.hwnd {
            "foreground_changed"
        } else {
            return Ok(());
        };
        Err(FocusFailure {
            final_recheck,
            ..FocusFailure::new(reason)
        })
    }

    fn check_focus(&self) -> Result<(), FocusFailure> {
        self.focus_guard(false)?;
        let now = unsafe { self.automation.GetFocusedElement() }.map_err(|error| FocusFailure {
            hresult: Some(error.code().0),
            ..FocusFailure::new("focused_element_error")
        })?;
        let stale_own = unsafe { now.CurrentProcessId() }.ok() == Some(std::process::id() as i32)
            && unsafe { now.CurrentHasKeyboardFocus() }
                .ok()
                .is_some_and(|has| !has.as_bool());
        let password = declared_password(if stale_own { &self.focused } else { &now });
        if !safe_password_status(password) {
            return Err(FocusFailure {
                declared_password: password,
                ..FocusFailure::new("password_unknown_or_true")
            });
        }
        let same = if stale_own {
            false
        } else {
            unsafe { self.automation.CompareElements(&now, &self.focused) }
                .map_err(|error| FocusFailure {
                    declared_password: password,
                    hresult: Some(error.code().0),
                    ..FocusFailure::new("identity_mismatch_or_error")
                })?
                .as_bool()
        };
        let original_focused = stale_own
            .then(|| {
                unsafe { self.focused.CurrentHasKeyboardFocus() }
                    .ok()
                    .map(|has| has.as_bool())
            })
            .flatten();
        if !poll_identity_matches(same, stale_own, original_focused) {
            return Err(FocusFailure {
                declared_password: password,
                ..FocusFailure::new("identity_mismatch_or_error")
            });
        }
        drop(now);
        self.focus_guard(true).map_err(|mut failure| {
            failure.declared_password = password;
            failure
        })
    }
}

impl Drop for UiaField {
    fn drop(&mut self) {
        self.observation.take();
        if let Some(handler) = self.handler.take() {
            unsafe {
                drop(self.automation.RemoveFocusChangedEventHandler(&handler));
            }
        }
    }
}

struct FocusElementMetadata {
    role: Result<i32, i32>,
    has_keyboard_focus: Result<bool, i32>,
    target_process: Result<bool, i32>,
}

fn focus_element_metadata(element: &IUIAutomationElement, target_pid: u32) -> FocusElementMetadata {
    unsafe {
        FocusElementMetadata {
            role: element
                .CurrentControlType()
                .map(|role| role.0)
                .map_err(|error| error.code().0),
            has_keyboard_focus: element
                .CurrentHasKeyboardFocus()
                .map(|focused| focused.as_bool())
                .map_err(|error| error.code().0),
            target_process: element
                .CurrentProcessId()
                .map(|pid| pid as u32 == target_pid)
                .map_err(|error| error.code().0),
        }
    }
}

fn runtime_id(element: &IUIAutomationElement) -> windows::core::Result<Vec<i32>> {
    let array = unsafe { element.GetRuntimeId() }?;
    unsafe { copy_owned_runtime_id(array) }
}

struct RuntimeIdArray(*mut SAFEARRAY);

impl Drop for RuntimeIdArray {
    fn drop(&mut self) {
        unsafe {
            drop(SafeArrayDestroy(self.0));
        }
    }
}

unsafe fn copy_owned_runtime_id(array: *mut SAFEARRAY) -> windows::core::Result<Vec<i32>> {
    if array.is_null() {
        return Err(windows::core::Error::from_hresult(E_POINTER));
    }
    let _owned = RuntimeIdArray(array);
    unsafe {
        if SafeArrayGetDim(array) != 1
            || SafeArrayGetVartype(array)? != VT_I4
            || SafeArrayGetElemsize(array) != std::mem::size_of::<i32>() as u32
        {
            return Err(windows::core::Error::from_hresult(E_INVALIDARG));
        }
        let lower = SafeArrayGetLBound(array, 1)?;
        let upper = SafeArrayGetUBound(array, 1)?;
        let count = i64::from(upper) - i64::from(lower) + 1;
        if !(1..=128).contains(&count) {
            return Err(windows::core::Error::from_hresult(E_INVALIDARG));
        }
        let mut identity = Vec::with_capacity(count as usize);
        for index in lower..=upper {
            let mut value = 0_i32;
            SafeArrayGetElement(array, &index, (&mut value as *mut i32).cast())?;
            identity.push(value);
        }
        Ok(identity)
    }
}

#[derive(Default)]
struct FocusWatch {
    runtime_id: Option<Vec<i32>>,
    containers: Vec<Vec<i32>>,
    target_pid: u32,
    hwnd: isize,
    left: AtomicBool,
    input_blocked: AtomicBool,
    cancellation: Mutex<Option<EditCancellation>>,
    event_reports: AtomicUsize,
}

impl FocusWatch {
    fn new(runtime_id: Option<Vec<i32>>, target_pid: u32, hwnd: isize) -> Self {
        Self {
            runtime_id,
            target_pid,
            hwnd,
            ..Self::default()
        }
    }

    fn with_containers(mut self, containers: Vec<Vec<i32>>) -> Self {
        self.containers = containers;
        self
    }

    fn is_container(&self, sender: &[i32]) -> bool {
        !sender.is_empty() && self.containers.iter().any(|id| id.as_slice() == sender)
    }

    fn changed_from(
        &self,
        sender_runtime_id: Option<&[i32]>,
        has_keyboard_focus: Option<bool>,
        foreground_matches: bool,
        sender_in_target: Option<bool>,
        sender_is_own: bool,
    ) -> Option<bool> {
        let same = self
            .runtime_id
            .as_deref()
            .filter(|identity| !identity.is_empty())
            .zip(sender_runtime_id.filter(|identity| !identity.is_empty()))
            .map(|(original, sender)| original == sender || self.is_container(sender));
        if foreground_matches
            && (sender_is_own
                || (sender_in_target == Some(false) && has_keyboard_focus == Some(false)))
        {
            return same;
        }
        if !foreground_matches || same.is_none() || has_keyboard_focus.is_none() {
            self.changed();
        } else if has_keyboard_focus == Some(false) {
            if sender_in_target != Some(false) {
                self.block_input_observation();
            }
        } else if same != Some(true) {
            self.changed();
        }
        same
    }

    fn input_observation_allowed(&self) -> bool {
        !self.left.load(Ordering::SeqCst) && !self.input_blocked.load(Ordering::SeqCst)
    }

    fn attach(&self, cancellation: EditCancellation) -> bool {
        let mut slot = self
            .cancellation
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if !self.input_observation_allowed() {
            drop(slot);
            cancellation.cancel();
            false
        } else {
            *slot = Some(cancellation);
            true
        }
    }

    fn changed(&self) {
        self.left.store(true, Ordering::SeqCst);
        self.block_input_observation();
    }

    fn block_input_observation(&self) {
        self.input_blocked.store(true, Ordering::SeqCst);
        let cancellation = self
            .cancellation
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(cancellation) = cancellation {
            cancellation.cancel();
        }
    }
}

#[implement(IUIAutomationFocusChangedEventHandler)]
struct FocusChanged(Arc<FocusWatch>);

impl IUIAutomationFocusChangedEventHandler_Impl for FocusChanged_Impl {
    fn HandleFocusChangedEvent(
        &self,
        sender: Ref<IUIAutomationElement>,
    ) -> windows::core::Result<()> {
        let identity = sender.as_ref().map(runtime_id);
        let has_keyboard_focus = sender.as_ref().map(|element| {
            unsafe { element.CurrentHasKeyboardFocus() }
                .map(|focused| focused.as_bool())
                .map_err(|error| error.code().0)
        });
        let foreground_matches = foreground() == self.0.hwnd;
        let sender_pid = sender
            .as_ref()
            .and_then(|element| unsafe { element.CurrentProcessId() }.ok())
            .map(|pid| pid as u32);
        let sender_id = identity.as_ref().and_then(|result| result.as_deref().ok());
        let own_process = sender_pid == Some(std::process::id());
        let same = self.0.changed_from(
            sender_id,
            has_keyboard_focus.and_then(Result::ok),
            foreground_matches,
            sender_pid.map(|pid| pid == self.0.target_pid),
            own_process,
        );
        let container = sender_id.is_some_and(|id| self.0.is_container(id));
        if self.0.event_reports.fetch_add(1, Ordering::Relaxed) < 3 {
            let metadata = sender
                .as_ref()
                .map(|element| focus_element_metadata(element, self.0.target_pid));
            log::info!(
                "learn: focus event (sender_present: {}, same_runtime_id: {same:?}, container: {container}, hresult: {:?}, role: {:?}, has_keyboard_focus: {:?}, target_process: {:?}, own_process: {own_process}, foreground_matches: {foreground_matches}, input_blocked: {}, field_left: {})",
                identity.is_some(),
                identity
                    .as_ref()
                    .and_then(|result| result.as_ref().err())
                    .map(|error| format!("0x{:08X}", error.code().0 as u32)),
                metadata.as_ref().map(|metadata| metadata.role),
                has_keyboard_focus,
                metadata.as_ref().map(|metadata| metadata.target_process),
                self.0.input_blocked.load(Ordering::SeqCst),
                self.0.left.load(Ordering::SeqCst)
            );
        }
        Ok(())
    }
}

struct Com;
impl Com {
    fn join() -> Option<Self> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
            .ok()
            .ok()?;
        Some(Self)
    }
}
impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}
fn foreground() -> isize {
    unsafe { GetForegroundWindow() }.0 as isize
}

fn ends_terminal(events: &[EditEvent]) -> bool {
    events
        .iter()
        .any(|event| matches!(event, EditEvent::Enter | EditEvent::Invalidated))
}

fn checked_read<S, T>(
    state: &mut S,
    mut current: impl FnMut(&mut S) -> bool,
    read: impl FnOnce(&mut S) -> Option<T>,
) -> Option<T> {
    if !current(state) {
        return None;
    }
    let text = read(state)?;
    current(state).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_revised(revision: Option<Revision>, misheard: &str, word: &str) {
        let revision = revision.expect("a revision");
        assert!(revision.pasted.contains(misheard), "{revision:?}");
        assert!(revision.sent.contains(word), "{revision:?}");
        assert_ne!(revision.pasted, revision.sent);
    }

    #[test]
    fn logged_terminal_paste_overlay_backspaces_and_retyping_learns_the_name() {
        let pasted = "Please use Sample Tool Ex";
        let focus = FocusWatch::new(Some(vec![1, 2]), 7, 42);
        let mut keys = Keystrokes::with_enter(pasted, EnterKey::Submit).unwrap();
        focus.changed_from(Some(&[9]), Some(false), true, Some(false), true);
        assert!(focus.input_observation_allowed());
        for _ in 0.."Sample Tool Ex".len() {
            keys.apply(EditEvent::Backspace);
        }
        for byte in b"SampleToolX" {
            keys.apply(EditEvent::Ascii(*byte));
        }
        keys.apply(EditEvent::Enter);
        assert_eq!(keys.text(), Some("Please use SampleToolX"));
        assert_revised(keys.revision(), "Sample Tool Ex", "SampleToolX");
    }

    #[test]
    fn repeated_focus_events_for_the_same_runtime_id_do_not_cancel() {
        let original = vec![42, 7, 19];
        let focus = FocusWatch::new(Some(original.clone()), 0, 11);
        for _ in 0..3 {
            focus.changed_from(Some(&original), Some(true), true, Some(true), false);
            assert!(!focus.left.load(Ordering::SeqCst));
        }
    }

    #[test]
    fn different_or_unknown_focus_runtime_ids_cancel_immediately() {
        for (original, sender) in [
            (Some(vec![42, 7, 19]), Some(vec![42, 7, 20])),
            (Some(vec![42, 7, 19]), None),
            (None, Some(vec![42, 7, 19])),
            (None, None),
            (Some(vec![42, 7, 19]), Some(Vec::new())),
            (Some(Vec::new()), Some(Vec::new())),
        ] {
            let focus = FocusWatch::new(original, 0, 11);
            focus.changed_from(sender.as_deref(), Some(true), true, Some(true), false);
            assert!(focus.left.load(Ordering::SeqCst));
        }
    }

    #[test]
    fn a_focus_event_from_an_element_around_the_field_keeps_the_watch() {
        let original = vec![42, 7, 19];
        let document = vec![42, 7, 3];
        let window = vec![42, 1];
        let focus = FocusWatch::new(Some(original), 0, 11)
            .with_containers(vec![document.clone(), window.clone()]);
        for sender in [&document, &window] {
            assert_eq!(
                focus.changed_from(Some(sender), Some(true), true, Some(true), false),
                Some(true)
            );
        }
        assert!(!focus.left.load(Ordering::SeqCst));
        assert!(focus.input_observation_allowed());
    }

    #[test]
    fn an_element_around_the_field_does_not_hide_a_move_to_another_field() {
        let original = vec![42, 7, 19];
        let focus = FocusWatch::new(Some(original), 0, 11).with_containers(vec![vec![42, 7, 3]]);
        focus.changed_from(Some(&[42, 7, 3]), Some(true), true, Some(true), false);
        focus.changed_from(Some(&[42, 7, 20]), Some(true), true, Some(true), false);
        assert!(focus.left.load(Ordering::SeqCst));
    }

    #[test]
    fn the_elements_around_the_field_do_not_loosen_the_other_checks() {
        let original = vec![42, 7, 19];
        let document = vec![42, 7, 3];
        for (field, has_keyboard_focus, foreground_matches) in [
            (None, Some(true), true),
            (Some(original.clone()), Some(true), false),
            (Some(original.clone()), None, true),
        ] {
            let focus = FocusWatch::new(field, 0, 11).with_containers(vec![document.clone()]);
            focus.changed_from(
                Some(&document),
                has_keyboard_focus,
                foreground_matches,
                Some(true),
                false,
            );
            assert!(focus.left.load(Ordering::SeqCst));
        }
        let focus = FocusWatch::new(Some(original), 0, 11).with_containers(vec![Vec::new()]);
        assert!(!focus.is_container(&[]));
        focus.changed_from(Some(&[]), Some(true), true, Some(true), false);
        assert!(focus.left.load(Ordering::SeqCst));
    }

    #[test]
    fn a_matching_focus_event_never_revives_a_cancelled_watch() {
        let original = vec![42, 7, 19];
        let focus = FocusWatch::new(Some(original.clone()), 0, 11);
        focus.changed_from(Some(&[42, 7, 20]), Some(true), true, Some(true), false);
        focus.changed_from(Some(&original), Some(true), true, Some(true), false);
        assert!(focus.left.load(Ordering::SeqCst));
    }

    #[test]
    fn unfocused_background_event_preserves_field_and_blocks_input_observation() {
        let original = vec![42, 7, 19];
        let focus = FocusWatch::new(Some(original.clone()), 0, 11);
        focus.changed_from(Some(&[42, 7, 20]), Some(false), true, Some(true), false);
        assert!(!focus.left.load(Ordering::SeqCst));
        assert!(focus.input_blocked.load(Ordering::SeqCst));
        assert!(!focus.input_observation_allowed());
        focus.changed_from(Some(&original), Some(true), true, Some(true), false);
        assert!(!focus.left.load(Ordering::SeqCst));
        assert!(!focus.input_observation_allowed());
    }

    #[test]
    fn an_unfocused_element_of_another_process_changes_nothing_while_the_target_is_in_front() {
        let focus = FocusWatch::new(Some(vec![42, 7, 19]), 0, 11);
        focus.changed_from(Some(&[61, 2, 8]), Some(false), true, Some(false), false);
        assert!(!focus.left.load(Ordering::SeqCst));
        assert!(focus.input_observation_allowed());
    }

    #[test]
    fn an_unfocused_external_overlay_without_a_runtime_id_does_not_end_the_watch() {
        let focus = FocusWatch::new(Some(vec![42, 7, 19]), 0, 11);
        focus.changed_from(None, Some(false), true, Some(false), false);
        assert!(!focus.left.load(Ordering::SeqCst));
        assert!(focus.input_observation_allowed());
    }

    #[test]
    fn a_stale_own_overlay_in_the_focus_poll_keeps_the_original_focused_field() {
        assert!(poll_identity_matches(false, true, Some(true)));
        assert!(!poll_identity_matches(false, true, Some(false)));
        assert!(!poll_identity_matches(false, true, None));
        assert!(!poll_identity_matches(false, false, Some(true)));
    }

    #[test]
    fn own_process_focus_events_are_ignored_only_while_the_target_stays_in_front() {
        for runtime in [None, Some(vec![61, 2, 8])] {
            for focused in [None, Some(false), Some(true)] {
                let focus = FocusWatch::new(Some(vec![42, 7, 19]), 7, 11);
                focus.changed_from(runtime.as_deref(), focused, true, Some(false), true);
                assert!(!focus.left.load(Ordering::SeqCst));
                assert!(focus.input_observation_allowed());
                focus.changed_from(runtime.as_deref(), focused, false, Some(false), true);
                assert!(focus.left.load(Ordering::SeqCst));
            }
        }
    }

    #[test]
    fn another_native_terminal_control_is_a_different_field_even_in_the_same_process() {
        let focus = FocusWatch::new(Some(vec![42, 7, 19]), 7, 11)
            .with_containers(vec![vec![42, 7], vec![42]]);
        assert!(readable_role(UIA_TextControlTypeId.0, true, true));
        assert!(!readable_role(UIA_TextControlTypeId.0, true, false));
        focus.changed_from(Some(&[42, 7, 20]), Some(true), true, Some(true), false);
        assert!(focus.left.load(Ordering::SeqCst));
        assert!(!focus.input_observation_allowed());
    }

    #[test]
    fn another_process_still_ends_the_watch_when_it_has_the_focus_or_the_foreground_moved() {
        for (has_keyboard_focus, foreground_matches) in
            [(Some(true), true), (Some(false), false), (None, true)]
        {
            let focus = FocusWatch::new(Some(vec![42, 7, 19]), 0, 11);
            focus.changed_from(
                Some(&[61, 2, 8]),
                has_keyboard_focus,
                foreground_matches,
                Some(false),
                false,
            );
            assert!(
                focus.left.load(Ordering::SeqCst),
                "{has_keyboard_focus:?}, {foreground_matches}"
            );
        }
    }

    #[test]
    fn an_unfocused_sender_of_unknown_process_still_blocks_keyboard_observation() {
        let focus = FocusWatch::new(Some(vec![42, 7, 19]), 0, 11);
        focus.changed_from(Some(&[61, 2, 8]), Some(false), true, None, false);
        assert!(!focus.left.load(Ordering::SeqCst));
        assert!(!focus.input_observation_allowed());
    }

    #[test]
    fn focus_events_fail_closed_when_foreground_or_sender_focus_is_unknown() {
        let original = vec![42, 7, 19];
        for (sender, has_keyboard_focus, foreground_matches) in [
            (Some(original.clone()), Some(true), false),
            (Some(vec![42, 7, 20]), Some(false), false),
            (Some(original.clone()), None, true),
            (Some(vec![42, 7, 20]), None, true),
            (None, Some(false), true),
        ] {
            let focus = FocusWatch::new(Some(original.clone()), 0, 11);
            focus.changed_from(
                sender.as_deref(),
                has_keyboard_focus,
                foreground_matches,
                Some(true),
                false,
            );
            assert!(focus.left.load(Ordering::SeqCst));
        }
    }

    #[test]
    fn runtime_id_arrays_copy_integer_values_with_checked_native_bounds() {
        use windows::Win32::System::Ole::{SafeArrayCreateVector, SafeArrayPutElement};

        let values = [42_i32, 7, 19];
        for lower in [-3, 0, 5] {
            unsafe {
                let array = SafeArrayCreateVector(VT_I4, lower, values.len() as u32);
                assert!(!array.is_null());
                let owned = RuntimeIdArray(array);
                for (offset, value) in values.iter().enumerate() {
                    let index = lower + offset as i32;
                    SafeArrayPutElement(array, &index, (value as *const i32).cast()).unwrap();
                }
                std::mem::forget(owned);
                let copied = copy_owned_runtime_id(array).unwrap();
                assert!(copied == values);
            }
        }
    }

    #[test]
    fn runtime_id_arrays_reject_null_empty_wrong_type_and_wrong_dimensions() {
        use windows::Win32::System::Com::SAFEARRAYBOUND;
        use windows::Win32::System::Ole::{SafeArrayCreate, SafeArrayCreateVector};
        use windows::Win32::System::Variant::VT_UI4;

        unsafe {
            assert!(copy_owned_runtime_id(std::ptr::null_mut()).is_err());
            for (kind, count) in [(VT_I4, 0), (VT_UI4, 3), (VT_I4, 129)] {
                let array = SafeArrayCreateVector(kind, 0, count);
                assert!(!array.is_null());
                assert!(copy_owned_runtime_id(array).is_err());
            }
            let bounds = [
                SAFEARRAYBOUND {
                    cElements: 2,
                    lLbound: 0,
                },
                SAFEARRAYBOUND {
                    cElements: 2,
                    lLbound: 0,
                },
            ];
            let array = SafeArrayCreate(VT_I4, 2, bounds.as_ptr());
            assert!(!array.is_null());
            assert!(copy_owned_runtime_id(array).is_err());
        }
    }

    #[test]
    #[ignore = "requires an explicitly prepared non-sensitive foreground field"]
    fn native_read_only_foreground_probe() {
        use crate::paste::{Paster, WindowsPaster};

        let pasted = match std::env::var("RAPHAEL_NATIVE_PROBE_TEXT") {
            Ok(text) => text,
            Err(std::env::VarError::NotPresent) => {
                eprintln!("native learn probe: result=skipped reason=fixture_missing");
                return;
            }
            Err(std::env::VarError::NotUnicode(_)) => {
                panic!("native learn probe: result=failed reason=fixture_not_unicode");
            }
        };
        assert!(
            !pasted.trim().is_empty(),
            "native learn probe: result=failed reason=fixture_empty"
        );

        struct MetadataLogger;
        impl log::Log for MetadataLogger {
            fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
                metadata.target().ends_with("::learn::uia")
            }

            fn log(&self, record: &log::Record<'_>) {
                if !self.enabled(record.metadata()) {
                    return;
                }
                let message = record.args().to_string();
                if message.starts_with("learn: probe stopped (stage:")
                    || message.starts_with("learn: field probe (sources:")
                    || message.starts_with("learn: focus identity (")
                    || message.starts_with("learn: focus event (")
                    || message.starts_with("learn: initial focus metadata (")
                    || message.starts_with("learn: failed focus snapshot (")
                {
                    eprintln!("{message}");
                }
            }

            fn flush(&self) {}
        }
        static LOGGER: MetadataLogger = MetadataLogger;
        assert!(
            log::set_logger(&LOGGER).is_ok(),
            "native learn probe: result=failed reason=logger_already_installed; run this test alone"
        );
        log::set_max_level(log::LevelFilter::Info);

        let target = WindowsPaster::new().foreground().unwrap_or_else(|| {
            panic!("native learn probe: result=failed reason=foreground_unavailable")
        });
        eprintln!(
            "native learn probe: phase=discovery target_kind={:?} elevated={} fixture_chars={}",
            classify(&target.process_name),
            target.is_elevated,
            pasted.chars().count()
        );
        let scope = WatchScope {
            deadline: Instant::now() + Duration::from_secs(60),
            generation: Arc::new(std::sync::atomic::AtomicU64::new(0)),
            started: 0,
            input: None,
        };
        let mut field = UiaProbe
            .after_paste(&target, &pasted, scope)
            .unwrap_or_else(|| {
                panic!(
                    "native learn probe: result=failed phase=discovery; see fixed probe metadata above"
                )
            });
        match field.read() {
            Snapshot::Text(text) => {
                let found = Tracker::new(&text, &pasted).is_some();
                eprintln!(
                    "native learn probe: phase=initial snapshot=text read_chars={} fixture_found={found}",
                    text.chars().count()
                );
                assert!(
                    found,
                    "native learn probe: result=failed phase=initial reason=fixture_not_found"
                );
            }
            Snapshot::Left | Snapshot::Paused | Snapshot::Cleared => {
                panic!("native learn probe: result=failed phase=initial reason=field_left");
            }
        }
        drop(field);
        eprintln!("native learn probe: result=passed");
    }

    #[test]
    fn the_modern_client_class_is_tried_first_and_the_original_only_when_it_fails() {
        use std::cell::Cell;

        let originals = Cell::new(0);
        let made = create_in_order(
            || Ok::<_, i32>("modern"),
            || {
                originals.set(originals.get() + 1);
                Ok("original")
            },
        );
        assert_eq!(made, Ok(("modern", ClientClass::Modern)));
        assert_eq!(originals.get(), 0);

        let made = create_in_order(
            || Err(-2147467262),
            || {
                originals.set(originals.get() + 1);
                Ok("original")
            },
        );
        assert_eq!(made, Ok(("original", ClientClass::Original)));
        assert_eq!(originals.get(), 1);
    }

    #[test]
    fn when_no_client_class_can_be_made_the_original_error_is_reported() {
        let made: Result<(&str, ClientClass), i32> = create_in_order(|| Err(1), || Err(2));
        assert_eq!(made, Err(2));
    }

    #[test]
    fn discovery_is_retried_a_few_times_inside_one_second() {
        let start = Instant::now();
        let mut retries = Retries::new(start, start + Duration::from_secs(60));
        let mut now = start;
        let mut pauses = Vec::new();
        while let Some(pause) = retries.next(now) {
            pauses.push(pause);
            now += pause + Duration::from_millis(40);
        }
        assert_eq!(pauses, DISCOVERY_PAUSES);
        assert!(now - start <= DISCOVERY_WINDOW);
    }

    #[test]
    fn a_retry_that_would_end_after_the_window_is_not_made() {
        let start = Instant::now();
        let mut retries = Retries::new(start, start + Duration::from_secs(60));
        assert_eq!(retries.next(start + Duration::from_millis(900)), None);
        let mut retries = Retries::new(start, start + Duration::from_secs(60));
        assert!(retries.next(start + Duration::from_millis(849)).is_some());
        assert_eq!(retries.next(start + Duration::from_millis(851)), None);
    }

    #[test]
    fn the_end_of_the_watch_ends_the_retries_before_the_window_does() {
        let start = Instant::now();
        let mut retries = Retries::new(start, start + Duration::from_millis(100));
        assert_eq!(retries.next(start), None);
        let mut retries = Retries::new(start, start - Duration::from_millis(1));
        assert_eq!(retries.next(start), None);
    }

    #[test]
    fn only_a_live_watch_in_the_target_with_no_input_since_the_paste_is_worth_a_retry() {
        assert!(discovery_wanted(true, true, None));
        assert!(discovery_wanted(true, true, Some(true)));
        assert!(!discovery_wanted(true, true, Some(false)));
        assert!(!discovery_wanted(true, false, Some(true)));
        assert!(!discovery_wanted(false, true, Some(true)));
    }

    #[test]
    fn only_apps_that_build_their_tree_on_demand_are_given_another_try() {
        assert!(tree_is_built_on_demand(AppKind::Chromium));
        assert!(tree_is_built_on_demand(AppKind::CodeEditor));
        assert!(!tree_is_built_on_demand(AppKind::Terminal));
        assert!(!tree_is_built_on_demand(AppKind::Other));
    }

    #[test]
    fn any_electron_window_is_a_chromium_one_whatever_its_executable() {
        let electron = Some("Chrome_WidgetWin_1".to_owned());
        assert_eq!(
            refine_kind(AppKind::Other, electron.clone()),
            AppKind::Chromium
        );
        assert_eq!(
            refine_kind(AppKind::Other, Some("Chrome_WidgetWin_0".to_owned())),
            AppKind::Chromium
        );
        assert_eq!(
            refine_kind(AppKind::CodeEditor, electron.clone()),
            AppKind::CodeEditor
        );
        assert_eq!(refine_kind(AppKind::Terminal, electron), AppKind::Terminal);
        for class in [
            Some("Notepad".to_owned()),
            Some("Qt51517QWindowIcon".to_owned()),
            None,
        ] {
            assert_eq!(refine_kind(AppKind::Other, class), AppKind::Other);
        }
    }

    #[test]
    fn a_focus_check_that_failed_because_the_tree_was_not_built_may_be_retried() {
        for reason in [
            "identity_mismatch_or_error",
            "focused_element_error",
            "focus_event",
        ] {
            assert!(focus_failure_may_clear(reason, Some(false)), "{reason}");
        }
        assert!(focus_failure_may_clear("password_unknown_or_true", None));
        assert!(!focus_failure_may_clear(
            "password_unknown_or_true",
            Some(true)
        ));
        assert!(!focus_failure_may_clear("scope_cancelled", None));
        assert!(!focus_failure_may_clear("foreground_changed", None));
        assert!(!focus_failure_may_clear("anything_else", None));
    }

    #[test]
    fn a_refusal_is_never_retryable_and_an_unready_tree_is() {
        assert!(!Failure::stop("target_changed_after_discovery").retry);
        let unready = Failure::tree("focused_ancestry", None);
        assert!(unready.retry);
        assert!(unready.detail.is_empty());
        let error = windows::core::Error::from_hresult(E_POINTER);
        assert_eq!(
            Failure::tree("focused_element", Some(&error)).detail,
            ", hresult: 0x80004003"
        );
    }

    #[test]
    fn only_explicitly_non_password_fields_are_safe() {
        assert!(safe_password_status(Some(false)));
        assert!(!safe_password_status(Some(true)));
        assert!(!safe_password_status(None));
    }

    #[test]
    fn an_editor_whose_input_box_is_empty_is_hiding_its_text() {
        let hides = |kind, keyboard_field, empty, panel, pasted| {
            editor_hides_text(kind, keyboard_field, empty, panel, pasted)
        };
        assert!(hides(
            AppKind::CodeEditor,
            true,
            true,
            false,
            "pasted words"
        ));
        assert!(!hides(
            AppKind::CodeEditor,
            true,
            false,
            false,
            "pasted words"
        ));
        assert!(!hides(
            AppKind::CodeEditor,
            false,
            true,
            false,
            "pasted words"
        ));
        for kind in [AppKind::Chromium, AppKind::Terminal, AppKind::Other] {
            assert!(!hides(kind, true, true, false, "pasted words"));
        }
        assert!(!hides(AppKind::CodeEditor, true, true, false, " \n"));
        assert!(!hides(AppKind::CodeEditor, true, true, false, ""));
        assert!(!hides(
            AppKind::CodeEditor,
            true,
            true,
            true,
            "pasted words"
        ));
    }

    #[test]
    fn the_hidden_input_of_a_terminal_panel_is_told_from_the_editors_own() {
        assert!(is_terminal_panel_class("xterm-helper-textarea"));
        assert!(is_terminal_panel_class("input xterm-helper-textarea"));
        assert!(!is_terminal_panel_class(
            "inputarea monaco-mouse-cursor-text"
        ));
        assert!(!is_terminal_panel_class(""));
        assert!(!is_terminal_panel_class("not-xterm"));
    }

    #[test]
    fn empty_means_something_was_read_and_all_of_it_was_blank() {
        assert!(all_sources_empty(1, 0));
        assert!(all_sources_empty(3, 0));
        assert!(!all_sources_empty(0, 0), "nothing could be read");
        assert!(!all_sources_empty(1, 1));
        assert!(!all_sources_empty(0, 2));
    }

    #[test]
    fn enter_cancels_the_key_fallback_in_code_editors_unless_the_field_is_one_line() {
        assert_eq!(enter_key(AppKind::CodeEditor, false), EnterKey::Invalidate);
        assert_eq!(enter_key(AppKind::CodeEditor, true), EnterKey::Submit);
        for kind in [AppKind::Chromium, AppKind::Terminal, AppKind::Other] {
            assert_eq!(enter_key(kind, false), EnterKey::Submit);
            assert_eq!(enter_key(kind, true), EnterKey::Submit);
        }
    }

    #[test]
    fn only_a_win32_edit_box_without_the_multiline_style_is_one_line() {
        const WS_CHILD_VISIBLE: u32 = 0x5000_0000;
        assert!(is_single_line_edit("Edit", WS_CHILD_VISIBLE));
        assert!(is_single_line_edit("edit", WS_CHILD_VISIBLE | 0x80));
        assert!(!is_single_line_edit("Edit", WS_CHILD_VISIBLE | 0x0004));
        assert!(!is_single_line_edit("RICHEDIT50W", WS_CHILD_VISIBLE));
        assert!(!is_single_line_edit("Chrome_RenderWidgetHostHWND", 0));
        assert!(!is_single_line_edit("", 0));
    }

    #[test]
    fn only_edit_and_document_ancestors_supply_text() {
        assert!(readable_role(50004, false, false));
        assert!(readable_role(50030, false, false));
        assert!(!readable_role(50032, false, false));
        assert!(!readable_role(50033, false, false));
        assert!(!readable_role(50020, false, false));
    }

    #[test]
    fn the_focused_terminal_text_provider_is_eligible_without_opening_other_labels() {
        assert!(readable_role(UIA_TextControlTypeId.0, true, true));
        assert!(!readable_role(UIA_TextControlTypeId.0, true, false));
        assert!(!readable_role(UIA_TextControlTypeId.0, false, true));
        assert!(!readable_role(UIA_TextControlTypeId.0, false, false));
    }

    #[test]
    fn containing_web_documents_require_a_focused_child_range() {
        assert!(!document_is_scoped(false, false, false));
        assert!(document_is_scoped(false, false, true));
        assert!(document_is_scoped(false, true, false));
        assert!(document_is_scoped(true, false, false));
    }

    #[test]
    fn keyboard_fallback_requires_an_edit_field_not_a_renderer_container() {
        assert!(keyboard_field_role(50004));
        assert!(!keyboard_field_role(50030));
        assert!(!keyboard_field_role(50032));
        assert!(!keyboard_field_role(50033));
    }

    #[test]
    fn unknown_or_submitted_terminal_input_never_reads_a_later_screen() {
        assert!(!ends_terminal(&[]));
        assert!(ends_terminal(&[EditEvent::Enter]));
        assert!(ends_terminal(&[EditEvent::Invalidated]));
        assert!(ends_terminal(&[EditEvent::Ascii(b'a'), EditEvent::Enter]));
        assert!(!ends_terminal(&[
            EditEvent::Backspace,
            EditEvent::Left { shift: false }
        ]));
    }

    #[test]
    fn a_guarded_read_checks_once_before_and_once_after_the_provider() {
        let mut checks = 0;
        let text = checked_read(
            &mut checks,
            |checks| {
                *checks += 1;
                true
            },
            |checks| {
                assert_eq!(*checks, 1, "one check before the read");
                Some("field text")
            },
        );
        assert_eq!(text, Some("field text"));
        assert_eq!(checks, 2, "and one after it");
    }

    #[test]
    fn a_failed_check_before_the_read_costs_one_check_and_no_read() {
        let mut checks = 0;
        let mut reads = 0;
        let text = checked_read(
            &mut (&mut checks, &mut reads),
            |(checks, _)| {
                **checks += 1;
                false
            },
            |(_, reads)| {
                **reads += 1;
                Some("never")
            },
        );
        assert_eq!(text, None);
        assert_eq!((checks, reads), (1, 0));
    }

    #[test]
    fn a_provider_reply_is_discarded_if_the_watch_ends_during_the_call() {
        #[derive(Clone, Copy)]
        enum DuringRead {
            Submit,
            UnknownInput,
            FocusChange,
            Cancel,
        }
        struct Provider {
            focused: bool,
            active: bool,
            pending: Vec<EditEvent>,
        }
        for event in [
            DuringRead::Submit,
            DuringRead::UnknownInput,
            DuringRead::FocusChange,
            DuringRead::Cancel,
        ] {
            let mut provider = Provider {
                focused: true,
                active: true,
                pending: Vec::new(),
            };
            let text = checked_read(
                &mut provider,
                |provider| provider.focused && provider.active && provider.pending.is_empty(),
                |provider| {
                    match event {
                        DuringRead::Submit => provider.pending.push(EditEvent::Enter),
                        DuringRead::UnknownInput => provider.pending.push(EditEvent::Invalidated),
                        DuringRead::FocusChange => provider.focused = false,
                        DuringRead::Cancel => provider.active = false,
                    }
                    Some("text returned after the watch ended")
                },
            );
            assert_eq!(text, None);
        }
    }

    #[test]
    fn an_inactive_watch_never_calls_the_provider() {
        let mut calls = 0;
        let text = checked_read(
            &mut calls,
            |_| false,
            |calls| {
                *calls += 1;
                Some("unrelated text")
            },
        );
        assert_eq!(text, None);
        assert_eq!(calls, 0);
    }
}
