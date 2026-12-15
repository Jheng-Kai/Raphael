use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation8, ExpandCollapseState_Collapsed, ExpandCollapseState_Expanded,
    ExpandCollapseState_PartiallyExpanded, IUIAutomation, IUIAutomation2,
    IUIAutomationCacheRequest, IUIAutomationElement, IUIAutomationExpandCollapsePattern,
    IUIAutomationInvokePattern, IUIAutomationScrollPattern, IUIAutomationSelectionItemPattern,
    IUIAutomationTogglePattern, IUIAutomationTreeWalker, IUIAutomationValuePattern, ScrollAmount,
    ScrollAmount_LargeDecrement, ScrollAmount_LargeIncrement, ScrollAmount_NoAmount,
    ToggleState_Indeterminate, ToggleState_Off, ToggleState_On, UIA_BoundingRectanglePropertyId,
    UIA_ComboBoxControlTypeId, UIA_ControlTypePropertyId, UIA_DocumentControlTypeId, UIA_E_TIMEOUT,
    UIA_EditControlTypeId, UIA_ExpandCollapseExpandCollapseStatePropertyId,
    UIA_ExpandCollapsePatternId, UIA_HasKeyboardFocusPropertyId, UIA_InvokePatternId,
    UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId,
    UIA_NamePropertyId, UIA_ScrollPatternId, UIA_SelectionItemIsSelectedPropertyId,
    UIA_SelectionItemPatternId, UIA_SpinnerControlTypeId, UIA_TitleBarControlTypeId,
    UIA_TogglePatternId, UIA_ToggleToggleStatePropertyId, UIA_ValueIsReadOnlyPropertyId,
    UIA_ValuePatternId, UIA_ValueValuePropertyId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSE_EVENT_FLAGS,
    MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MOVE, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput,
    VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GA_ROOT, GA_ROOTOWNER, GWL_EXSTYLE, GetAncestor, GetClassNameW,
    GetForegroundWindow, GetSystemMetrics, GetWindowLongW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, SM_CXVIRTUALSCREEN,
    SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_RESTORE, SetForegroundWindow,
    ShowWindow, WS_EX_TOOLWINDOW, WindowFromPoint,
};
use windows::core::{BOOL, BSTR, HSTRING, Interface, PCWSTR, PWSTR, w};

use super::keys::{self, Chord, Typed};
use super::policy::{self, Press, Reach};
use super::tree::{self, Caps, Entry, Props, UiNode};
use super::{Action, Desktop, Direction, Failure, Step, Ticket, WindowInfo, breaks_lines};

const JOB_TIMEOUT: Duration = Duration::from_secs(60);
const LOOK_BUDGET: Duration = Duration::from_secs(4);
const CALL_TIMEOUT_MS: u32 = 2_000;
const MAX_WINDOWS: usize = 40;
const SETTLE: Duration = Duration::from_millis(120);
const SCROLL_ANCESTORS: usize = 6;
const FOCUS_HOLDER_ANCESTORS: usize = 3;

type Job = Box<dyn FnOnce(&mut State) + Send>;

pub struct UiaDesktop {
    jobs: Mutex<mpsc::Sender<Job>>,
}

impl UiaDesktop {
    pub fn start() -> Option<Self> {
        let (jobs, inbox) = mpsc::channel::<Job>();
        let (ready, started) = mpsc::channel();
        std::thread::Builder::new()
            .name("raphael-computer".into())
            .spawn(move || {
                let joined = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
                let state = State::new();
                let _ = ready.send(state.is_some());
                if let Some(mut state) = state {
                    while let Ok(job) = inbox.recv() {
                        job(&mut state);
                    }
                    drop(state);
                }
                if joined {
                    unsafe { CoUninitialize() };
                }
            })
            .ok()?;
        if started.recv().unwrap_or(false) {
            Some(Self {
                jobs: Mutex::new(jobs),
            })
        } else {
            log::warn!("computer: no UI Automation client: the desktop cannot be operated");
            None
        }
    }

    fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut State) -> T + Send + 'static,
    ) -> Option<T> {
        let (done, result) = mpsc::channel();
        let job: Job = Box::new(move |state| {
            let _ = done.send(work(state));
        });
        crate::rpc::lock(&self.jobs).send(job).ok()?;
        let outcome = result.recv_timeout(JOB_TIMEOUT).ok();
        if outcome.is_none() {
            log::warn!("computer: a job of the desktop's thread did not finish in time");
        }
        outcome
    }
}

impl Desktop for UiaDesktop {
    fn windows(&self) -> Vec<WindowInfo> {
        self.run(|state| state.windows()).unwrap_or_default()
    }

    fn window(&self, id: i64) -> Option<WindowInfo> {
        self.run(move |state| state.window(id)).flatten()
    }

    fn look(&self, id: i64, ticket: &Ticket) -> Result<(Vec<Entry>, bool), Failure> {
        let ticket = ticket.clone();
        self.run(move |state| state.look(id, &ticket))
            .unwrap_or(Err(Failure::Failed))
    }

    fn act(&self, step: &Step, ticket: &Ticket) -> Result<&'static str, Failure> {
        let (step, ticket) = (step.clone(), ticket.clone());
        self.run(move |state| state.act(&step, &ticket))
            .unwrap_or(Err(Failure::Failed))
    }

    fn focus(&self, id: i64, ticket: &Ticket) -> Result<(), Failure> {
        let ticket = ticket.clone();
        self.run(move |state| {
            ticket.check()?;
            let hwnd = state.hwnd(id)?;
            bring_to_front(hwnd, &ticket)
        })
        .unwrap_or(Err(Failure::Failed))
    }

    fn forget(&self) {
        let _ = self.run(|state| {
            state.looks.clear();
            state.apps.clear();
        });
    }
}

struct State {
    automation: IUIAutomation,
    cache: IUIAutomationCacheRequest,
    tree: IUIAutomationTreeWalker,
    looks: HashMap<i64, Vec<IUIAutomationElement>>,
    apps: HashMap<u32, (String, String, bool)>,
}

impl State {
    fn new() -> Option<Self> {
        unsafe {
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok()?;
            if let Ok(bounded) = automation.cast::<IUIAutomation2>() {
                let _ = bounded.SetConnectionTimeout(CALL_TIMEOUT_MS);
                let _ = bounded.SetTransactionTimeout(CALL_TIMEOUT_MS);
            }
            let cache = automation.CreateCacheRequest().ok()?;
            for property in [
                UIA_ControlTypePropertyId,
                UIA_NamePropertyId,
                UIA_IsEnabledPropertyId,
                UIA_HasKeyboardFocusPropertyId,
                UIA_IsPasswordPropertyId,
                UIA_IsOffscreenPropertyId,
                UIA_BoundingRectanglePropertyId,
                UIA_ValueValuePropertyId,
                UIA_ValueIsReadOnlyPropertyId,
                UIA_ToggleToggleStatePropertyId,
                UIA_ExpandCollapseExpandCollapseStatePropertyId,
                UIA_SelectionItemIsSelectedPropertyId,
            ] {
                cache.AddProperty(property).ok()?;
            }
            for pattern in [
                UIA_InvokePatternId,
                UIA_TogglePatternId,
                UIA_SelectionItemPatternId,
                UIA_ExpandCollapsePatternId,
                UIA_ValuePatternId,
                UIA_ScrollPatternId,
            ] {
                cache.AddPattern(pattern).ok()?;
            }
            let tree = automation.ControlViewWalker().ok()?;
            Some(Self {
                automation,
                cache,
                tree,
                looks: HashMap::new(),
                apps: HashMap::new(),
            })
        }
    }

    fn hwnd(&self, id: i64) -> Result<HWND, Failure> {
        let hwnd = HWND(id as isize as *mut c_void);
        if unsafe { IsWindow(Some(hwnd)) }.as_bool() {
            Ok(hwnd)
        } else {
            Err(Failure::Gone)
        }
    }

    fn windows(&mut self) -> Vec<WindowInfo> {
        let mut found: Vec<HWND> = Vec::new();
        unsafe {
            let _ = EnumWindows(Some(collect_window), LPARAM((&raw mut found) as isize));
        }
        let foreground = unsafe { GetForegroundWindow() };
        let mut windows: Vec<WindowInfo> = found
            .into_iter()
            .filter_map(|hwnd| self.describe(hwnd, foreground))
            .take(MAX_WINDOWS)
            .collect();
        windows.sort_by_key(|window| !window.foreground);
        windows
    }

    fn window(&mut self, id: i64) -> Option<WindowInfo> {
        let hwnd = self.hwnd(id).ok()?;
        let foreground = unsafe { GetForegroundWindow() };
        self.describe(hwnd, foreground)
    }

    fn describe(&mut self, hwnd: HWND, foreground: HWND) -> Option<WindowInfo> {
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() || cloaked(hwnd) {
                return None;
            }
            if (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32) & WS_EX_TOOLWINDOW.0 != 0 {
                return None;
            }
        }
        let title = policy::clean(&window_text(hwnd), 200);
        if title.is_empty() {
            return None;
        }
        let class = class_name(hwnd);
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
        if class == "ApplicationFrameWindow" {
            pid = hosted_app(hwnd, pid)?;
        }
        if pid == 0 {
            return None;
        }
        let (exe, name, elevated) = self.app_of(pid);
        Some(WindowInfo {
            id: hwnd.0 as isize as i64,
            pid,
            exe,
            name,
            title,
            class,
            foreground: hwnd == foreground,
            elevated,
        })
    }

    fn app_of(&mut self, pid: u32) -> (String, String, bool) {
        self.apps
            .entry(pid)
            .or_insert_with(|| {
                let path = image_path(pid).unwrap_or_default();
                let exe = policy::exe_of(&path);
                let name = file_description(&path)
                    .map(|name| policy::clean(&name, 60))
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| policy::fallback_name(&exe));
                let elevated = crate::paste::describe_process(pid).1;
                (exe, name, elevated)
            })
            .clone()
    }

    fn look(&mut self, id: i64, ticket: &Ticket) -> Result<(Vec<Entry>, bool), Failure> {
        let hwnd = self.hwnd(id)?;
        let root = unsafe {
            self.automation
                .ElementFromHandleBuildCache(hwnd, &self.cache)
        }
        .map_err(|_| Failure::Gone)?;
        let walker = Walker {
            cache: &self.cache,
            tree: &self.tree,
        };
        let began = Instant::now();
        let shot = tree::build(
            Node {
                element: root,
                walker: &walker,
            },
            Caps::default(),
            || began.elapsed() > LOOK_BUDGET || !ticket.is_live(),
        );
        ticket.check()?;
        let elements = shot.nodes.into_iter().map(|node| node.element).collect();
        self.looks.insert(id, elements);
        log::debug!(
            "computer: a look of {} elements (cut: {})",
            shot.entries.len(),
            shot.truncated
        );
        Ok((shot.entries, shot.truncated))
    }

    fn element(&self, step: &Step) -> Result<Option<IUIAutomationElement>, Failure> {
        let Some(id) = step.element else {
            return Ok(None);
        };
        let elements = self.looks.get(&step.window).ok_or(Failure::Stale)?;
        let index = usize::try_from(id).map_err(|_| Failure::Stale)?;
        let element = elements
            .get(index.wrapping_sub(1))
            .ok_or(Failure::Stale)?
            .clone();
        match unsafe { element.CurrentIsPassword() } {
            Ok(password) if password.as_bool() => return Err(Failure::Password),
            Ok(_) => {}
            Err(_) => return Err(Failure::Stale),
        }
        if matches!(step.action, Action::Click | Action::Type(_)) && handoff(&element, step) {
            return Err(Failure::Handoff);
        }
        Ok(Some(element))
    }

    fn act(&mut self, step: &Step, ticket: &Ticket) -> Result<&'static str, Failure> {
        ticket.check()?;
        let hwnd = self.hwnd(step.window)?;
        let element = self.element(step)?;
        bring_to_front(hwnd, ticket)?;
        unsafe {
            match (&step.action, element) {
                (Action::Click, Some(element)) => {
                    let (name, automation_id) = (
                        text_of(element.CurrentName()),
                        text_of(element.CurrentAutomationId()),
                    );
                    policy::may_click(
                        self.closer(&element, &name, &automation_id),
                        step.confirmed,
                    )?;
                    click(&element, hwnd, ticket)
                }
                (Action::Focus, Some(element)) => {
                    ticket.check()?;
                    element
                        .SetFocus()
                        .map(|()| "focus")
                        .map_err(|_| Failure::Failed)
                }
                (Action::Scroll(direction), Some(element)) => {
                    self.scroll(&element, *direction, hwnd, ticket)
                }
                (Action::Type(text), element) => {
                    self.type_text(element.as_ref(), text, step, hwnd, ticket)
                }
                (Action::Keys(chord), element) => {
                    if let Some(element) = &element {
                        give_focus(element, ticket)?;
                    }
                    self.check_focus(hwnd, element.as_ref(), Press::Keys(*chord), step)?;
                    send(ticket, &chord_inputs(*chord)).map(|()| "keyboard")
                }
                _ => Err(Failure::BadRequest),
            }
        }
    }

    fn check_focus(
        &self,
        hwnd: HWND,
        target: Option<&IUIAutomationElement>,
        press: Press,
        step: &Step,
    ) -> Result<(), Failure> {
        if !in_front(hwnd) {
            return Err(Failure::Failed);
        }
        let reach = unsafe {
            let focused = self
                .automation
                .GetFocusedElement()
                .map_err(|_| Failure::Failed)?;
            let password = focused
                .CurrentIsPassword()
                .map_err(|_| Failure::Failed)?
                .as_bool();
            let name = text_of(focused.CurrentName());
            let automation_id = text_of(focused.CurrentAutomationId());
            let role = focused.CurrentControlType().map(|c| c.0).unwrap_or(0);
            let text_role = role == UIA_EditControlTypeId.0 || role == UIA_DocumentControlTypeId.0;
            Reach {
                password,
                handoff: policy::is_handoff_name(&name) && !step.clears(&name),
                on_target: target.is_none_or(|target| self.holds_focus(target, &focused)),
                edits_text: edits_text(&focused),
                sends: policy::is_confirm_name(&name),
                message_box: text_role && policy::is_message_name(&name),
                closes: policy::closes(self.closer(&focused, &name, &automation_id)),
            }
        };
        policy::may_reach(reach, press, step.confirmed)
    }

    fn closer<'a>(
        &self,
        element: &IUIAutomationElement,
        name: &'a str,
        automation_id: &'a str,
    ) -> policy::Closer<'a> {
        let in_title_bar = unsafe {
            self.automation
                .RawViewWalker()
                .and_then(|walker| walker.GetParentElement(element))
                .and_then(|parent| parent.CurrentControlType())
                .is_ok_and(|role| role == UIA_TitleBarControlTypeId)
        };
        policy::Closer {
            name,
            automation_id,
            in_title_bar,
        }
    }

    fn holds_focus(&self, target: &IUIAutomationElement, focused: &IUIAutomationElement) -> bool {
        unsafe {
            let same = |a: &IUIAutomationElement, b: &IUIAutomationElement| -> bool {
                self.automation
                    .CompareElements(a, b)
                    .is_ok_and(|same| same.as_bool())
            };
            if same(target, focused) {
                return true;
            }
            let role = target.CurrentControlType().map(|c| c.0).unwrap_or(0);
            if role != UIA_ComboBoxControlTypeId.0 && role != UIA_SpinnerControlTypeId.0 {
                return false;
            }
            let Ok(walker) = self.automation.RawViewWalker() else {
                return false;
            };
            let mut current = walker.GetParentElement(focused).ok();
            for _ in 0..FOCUS_HOLDER_ANCESTORS {
                let Some(here) = current.take() else { break };
                if same(target, &here) {
                    return true;
                }
                current = walker.GetParentElement(&here).ok();
            }
            false
        }
    }

    unsafe fn type_text(
        &self,
        element: Option<&IUIAutomationElement>,
        text: &str,
        step: &Step,
        hwnd: HWND,
        ticket: &Ticket,
    ) -> Result<&'static str, Failure> {
        unsafe {
            if let Some(element) = element {
                let role = element.CurrentControlType().map(|c| c.0).unwrap_or(0);
                if (role == UIA_EditControlTypeId.0 || role == UIA_ComboBoxControlTypeId.0)
                    && let Ok(value) =
                        element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                    && value.CurrentIsReadOnly().is_ok_and(|r| !r.as_bool())
                {
                    ticket.check()?;
                    if value.SetValue(&BSTR::from(text)).is_ok() {
                        return Ok("value");
                    }
                }
            }
            if breaks_lines(text) && !step.confirmed {
                return Err(Failure::Unconfirmed);
            }
            if let Some(element) = element {
                give_focus(element, ticket)?;
            }
        }
        let press = Press::Text {
            line_breaks: breaks_lines(text),
        };
        for batch in keys::typing(text) {
            self.check_focus(hwnd, element, press, step)?;
            match batch {
                Typed::Units(units) => inject(ticket, &unit_inputs(&units))?,
                Typed::Enter => {
                    inject(ticket, &enter_inputs())?;
                    std::thread::sleep(SETTLE);
                }
            }
        }
        std::thread::sleep(SETTLE);
        Ok("keyboard")
    }

    unsafe fn scroll(
        &self,
        element: &IUIAutomationElement,
        direction: Direction,
        hwnd: HWND,
        ticket: &Ticket,
    ) -> Result<&'static str, Failure> {
        let (horizontal, vertical): (ScrollAmount, ScrollAmount) = match direction {
            Direction::Up => (ScrollAmount_NoAmount, ScrollAmount_LargeDecrement),
            Direction::Down => (ScrollAmount_NoAmount, ScrollAmount_LargeIncrement),
            Direction::Left => (ScrollAmount_LargeDecrement, ScrollAmount_NoAmount),
            Direction::Right => (ScrollAmount_LargeIncrement, ScrollAmount_NoAmount),
        };
        unsafe {
            if let Ok(walker) = self.automation.RawViewWalker() {
                let mut current = Some(element.clone());
                for _ in 0..=SCROLL_ANCESTORS {
                    let Some(here) = current.take() else { break };
                    if let Ok(pattern) =
                        here.GetCurrentPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId)
                    {
                        ticket.check()?;
                        if pattern.Scroll(horizontal, vertical).is_ok() {
                            return Ok("scroll");
                        }
                    }
                    current = walker.GetParentElement(&here).ok();
                }
            }
            let point = centre(element)?;
            if !point_is_windows(point, hwnd) {
                return Err(Failure::Failed);
            }
            let notch: i32 = 120 * 3;
            let (flags, amount) = match direction {
                Direction::Up => (MOUSEEVENTF_WHEEL, notch),
                Direction::Down => (MOUSEEVENTF_WHEEL, -notch),
                Direction::Left => (MOUSEEVENTF_HWHEEL, -notch),
                Direction::Right => (MOUSEEVENTF_HWHEEL, notch),
            };
            let mut inputs = vec![mouse_move(point)];
            inputs.push(mouse(flags, amount as u32, 0, 0));
            send(ticket, &inputs).map(|()| "wheel")
        }
    }
}

struct Walker<'a> {
    cache: &'a IUIAutomationCacheRequest,
    tree: &'a IUIAutomationTreeWalker,
}

struct Node<'a> {
    element: IUIAutomationElement,
    walker: &'a Walker<'a>,
}

impl UiNode for Node<'_> {
    fn props(&self) -> Props {
        let e = &self.element;
        unsafe {
            let flag = |value: windows::core::Result<BOOL>| value.is_ok_and(|v| v.as_bool());
            let password = flag(e.CachedIsPassword());
            let mut actions = Vec::new();
            let mut state = None;
            let mut value = None;
            if e.GetCachedPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                .is_ok()
            {
                actions.push("invoke");
            }
            if let Ok(toggle) =
                e.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
            {
                actions.push("toggle");
                state = match toggle.CachedToggleState() {
                    Ok(s) if s == ToggleState_On => Some("on"),
                    Ok(s) if s == ToggleState_Off => Some("off"),
                    Ok(s) if s == ToggleState_Indeterminate => Some("mixed"),
                    _ => None,
                };
            }
            if let Ok(item) = e
                .GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
            {
                actions.push("select");
                if flag(item.CachedIsSelected()) {
                    state = Some("selected");
                }
            }
            if let Ok(expand) = e.GetCachedPatternAs::<IUIAutomationExpandCollapsePattern>(
                UIA_ExpandCollapsePatternId,
            ) {
                match expand.CachedExpandCollapseState() {
                    Ok(s)
                        if s == ExpandCollapseState_Expanded
                            || s == ExpandCollapseState_PartiallyExpanded =>
                    {
                        actions.push("expand");
                        state = Some("expanded");
                    }
                    Ok(s) if s == ExpandCollapseState_Collapsed => {
                        actions.push("expand");
                        state = Some("collapsed");
                    }
                    _ => {}
                }
            }
            if let Ok(pattern) =
                e.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            {
                if !flag(pattern.CachedIsReadOnly()) {
                    actions.push("value");
                }
                if !password {
                    value = pattern.CachedValue().ok().map(|v| v.to_string());
                }
            }
            if e.GetCachedPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId)
                .is_ok()
            {
                actions.push("scroll");
            }
            let rect = e.CachedBoundingRectangle().ok().and_then(|r| {
                let (w, h) = (r.right - r.left, r.bottom - r.top);
                (w > 0 && h > 0).then_some([r.left, r.top, w, h])
            });
            Props {
                control_type: e.CachedControlType().map(|c| c.0).unwrap_or(50_025),
                name: e.CachedName().map(|n| n.to_string()).unwrap_or_default(),
                value,
                enabled: flag(e.CachedIsEnabled()),
                focused: flag(e.CachedHasKeyboardFocus()),
                password,
                offscreen: flag(e.CachedIsOffscreen()),
                state,
                actions,
                rect,
            }
        }
    }

    fn children(&self, room: usize, stop: &dyn Fn() -> bool) -> (Vec<Self>, bool) {
        let mut found = Vec::new();
        unsafe {
            let tree = self.walker.tree;
            let mut next = tree
                .GetFirstChildElementBuildCache(&self.element, self.walker.cache)
                .ok();
            while let Some(element) = next {
                if found.len() >= room || stop() {
                    return (found, true);
                }
                next = tree
                    .GetNextSiblingElementBuildCache(&element, self.walker.cache)
                    .ok();
                found.push(Node {
                    element,
                    walker: self.walker,
                });
            }
        }
        (found, false)
    }
}

unsafe fn click(
    element: &IUIAutomationElement,
    hwnd: HWND,
    ticket: &Ticket,
) -> Result<&'static str, Failure> {
    let made = |result: windows::core::Result<()>| match result {
        Ok(()) => true,
        Err(error) => error.code().0 as u32 == UIA_E_TIMEOUT,
    };
    unsafe {
        if let Ok(invoke) =
            element.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
        {
            ticket.check()?;
            if made(invoke.Invoke()) {
                return Ok("invoke");
            }
        }
        if let Ok(toggle) =
            element.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
        {
            ticket.check()?;
            if made(toggle.Toggle()) {
                return Ok("toggle");
            }
        }
        if let Ok(item) = element
            .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
        {
            ticket.check()?;
            if made(item.Select()) {
                return Ok("select");
            }
        }
        if let Ok(expand) = element
            .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
        {
            ticket.check()?;
            let collapsed = expand
                .CurrentExpandCollapseState()
                .is_ok_and(|s| s == ExpandCollapseState_Collapsed);
            let done = if collapsed {
                expand.Expand()
            } else {
                expand.Collapse()
            };
            if made(done) {
                return Ok(if collapsed { "expand" } else { "collapse" });
            }
        }
        let point = centre(element)?;
        if !point_is_windows(point, hwnd) {
            return Err(Failure::Failed);
        }
        send(
            ticket,
            &[
                mouse_move(point),
                mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0),
                mouse(MOUSEEVENTF_LEFTUP, 0, 0, 0),
            ],
        )
        .map(|()| "mouse")
    }
}

unsafe fn centre(element: &IUIAutomationElement) -> Result<POINT, Failure> {
    let rect: RECT = unsafe { element.CurrentBoundingRectangle() }.map_err(|_| Failure::Stale)?;
    if rect.right <= rect.left || rect.bottom <= rect.top {
        return Err(Failure::Failed);
    }
    Ok(POINT {
        x: rect.left + (rect.right - rect.left) / 2,
        y: rect.top + (rect.bottom - rect.top) / 2,
    })
}

fn point_is_windows(point: POINT, hwnd: HWND) -> bool {
    unsafe {
        let there = WindowFromPoint(point);
        !there.is_invalid() && GetAncestor(there, GA_ROOT) == GetAncestor(hwnd, GA_ROOT)
    }
}

fn fronts(front: isize, front_root: isize, front_root_owner: isize, target: isize) -> bool {
    front != 0 && target != 0 && [front, front_root, front_root_owner].contains(&target)
}

fn in_front(hwnd: HWND) -> bool {
    unsafe {
        let front = GetForegroundWindow();
        if front.is_invalid() {
            return false;
        }
        let handle = |hwnd: HWND| hwnd.0 as isize;
        fronts(
            handle(front),
            handle(GetAncestor(front, GA_ROOT)),
            handle(GetAncestor(front, GA_ROOTOWNER)),
            handle(GetAncestor(hwnd, GA_ROOT)),
        )
    }
}

fn bring_to_front(hwnd: HWND, ticket: &Ticket) -> Result<(), Failure> {
    const UNASSIGNED: u16 = 0xE8;
    if in_front(hwnd) {
        return Ok(());
    }
    let pressed = inject(
        ticket,
        &[
            key(UNASSIGNED, 0, KEYBD_EVENT_FLAGS::default()),
            key(UNASSIGNED, 0, KEYEVENTF_KEYUP),
        ],
    );
    if pressed == Err(Failure::Stopped) {
        return pressed;
    }
    ticket.check()?;
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let _ = SetForegroundWindow(hwnd);
    }
    std::thread::sleep(SETTLE);
    Ok(())
}

fn inject(ticket: &Ticket, inputs: &[INPUT]) -> Result<(), Failure> {
    ticket.check()?;
    let sent = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err(Failure::Failed)
    }
}

fn send(ticket: &Ticket, inputs: &[INPUT]) -> Result<(), Failure> {
    inject(ticket, inputs)?;
    std::thread::sleep(SETTLE);
    Ok(())
}

fn text_of(value: windows::core::Result<BSTR>) -> String {
    value.map(|text| text.to_string()).unwrap_or_default()
}

fn give_focus(element: &IUIAutomationElement, ticket: &Ticket) -> Result<(), Failure> {
    ticket.check()?;
    unsafe { element.SetFocus() }.map_err(|_| Failure::Focus)?;
    std::thread::sleep(SETTLE);
    Ok(())
}

fn edits_text(element: &IUIAutomationElement) -> bool {
    unsafe {
        let role = element.CurrentControlType().map(|c| c.0).unwrap_or(0);
        (role == UIA_EditControlTypeId.0 || role == UIA_DocumentControlTypeId.0)
            && element
                .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .is_ok_and(|value| value.CurrentIsReadOnly().is_ok_and(|r| !r.as_bool()))
    }
}

fn handoff(element: &IUIAutomationElement, step: &Step) -> bool {
    unsafe { element.CurrentName() }.is_ok_and(|name| {
        let name = name.to_string();
        policy::is_handoff_name(&name) && !step.clears(&name)
    })
}

fn key(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: handy_keys::RAPHAEL_INPUT_MARKER,
            },
        },
    }
}

fn mouse(flags: MOUSE_EVENT_FLAGS, data: u32, dx: i32, dy: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: handy_keys::RAPHAEL_INPUT_MARKER,
            },
        },
    }
}

fn mouse_move(point: POINT) -> INPUT {
    let (left, top, width, height) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN).max(2),
            GetSystemMetrics(SM_CYVIRTUALSCREEN).max(2),
        )
    };
    let scale = |at: i32, from: i32, size: i32| {
        ((i64::from(at - from) * 65_535) / i64::from(size - 1)).clamp(0, 65_535) as i32
    };
    mouse(
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        0,
        scale(point.x, left, width),
        scale(point.y, top, height),
    )
}

fn chord_inputs(chord: Chord) -> Vec<INPUT> {
    const CONTROL: u16 = 0x11;
    const SHIFT: u16 = 0x10;
    const ALT: u16 = 0x12;
    let held: Vec<u16> = [
        (chord.ctrl, CONTROL),
        (chord.shift, SHIFT),
        (chord.alt, ALT),
    ]
    .into_iter()
    .filter_map(|(on, vk)| on.then_some(vk))
    .collect();
    let (vk, extended) = chord.key.virtual_key();
    let extended = if extended {
        KEYEVENTF_EXTENDEDKEY
    } else {
        KEYBD_EVENT_FLAGS::default()
    };
    let mut inputs: Vec<INPUT> = held
        .iter()
        .map(|&m| key(m, 0, KEYBD_EVENT_FLAGS::default()))
        .collect();
    inputs.push(key(vk, 0, extended));
    inputs.push(key(vk, 0, extended | KEYEVENTF_KEYUP));
    inputs.extend(held.iter().rev().map(|&m| key(m, 0, KEYEVENTF_KEYUP)));
    inputs
}

fn unit_inputs(units: &[u16]) -> Vec<INPUT> {
    units
        .iter()
        .flat_map(|&unit| {
            [
                key(0, unit, KEYEVENTF_UNICODE),
                key(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
            ]
        })
        .collect()
}

fn enter_inputs() -> [INPUT; 2] {
    [
        key(0x0D, 0, KEYBD_EVENT_FLAGS::default()),
        key(0x0D, 0, KEYEVENTF_KEYUP),
    ]
}

unsafe extern "system" fn collect_window(hwnd: HWND, found: LPARAM) -> BOOL {
    let found = unsafe { &mut *(found.0 as *mut Vec<HWND>) };
    found.push(hwnd);
    BOOL::from(found.len() < 1024)
}

fn hosted_app(frame: HWND, frame_pid: u32) -> Option<u32> {
    struct Search {
        frame_pid: u32,
        found: u32,
    }
    unsafe extern "system" fn child(hwnd: HWND, search: LPARAM) -> BOOL {
        let search = unsafe { &mut *(search.0 as *mut Search) };
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
        if pid != 0 && pid != search.frame_pid {
            search.found = pid;
            return BOOL::from(false);
        }
        BOOL::from(true)
    }
    let mut search = Search {
        frame_pid,
        found: 0,
    };
    unsafe {
        let _ = EnumChildWindows(Some(frame), Some(child), LPARAM((&raw mut search) as isize));
    }
    (search.found != 0).then_some(search.found)
}

fn cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&raw mut cloaked).cast(),
            size_of::<u32>() as u32,
        )
    }
    .is_ok()
        && cloaked != 0
}

fn window_text(hwnd: HWND) -> String {
    let mut text = [0u16; 512];
    let len = unsafe { GetWindowTextW(hwnd, &mut text) };
    String::from_utf16_lossy(&text[..usize::try_from(len).unwrap_or(0).min(text.len())])
}

fn class_name(hwnd: HWND) -> String {
    let mut name = [0u16; 256];
    let len = unsafe { GetClassNameW(hwnd, &mut name) };
    String::from_utf16_lossy(&name[..usize::try_from(len).unwrap_or(0).min(name.len())])
}

fn image_path(pid: u32) -> Option<String> {
    unsafe {
        let process = windows::core::Owned::new(
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?,
        );
        let mut path = vec![0u16; 32_768];
        let mut len = path.len() as u32;
        QueryFullProcessImageNameW(
            *process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut len,
        )
        .ok()?;
        Some(String::from_utf16_lossy(&path[..len as usize]))
    }
}

fn file_description(path: &str) -> Option<String> {
    if path.is_empty() {
        return None;
    }
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let file = PCWSTR(wide.as_ptr());
    unsafe {
        let size = GetFileVersionInfoSizeW(file, None);
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        GetFileVersionInfoW(file, None, size, data.as_mut_ptr().cast()).ok()?;
        let mut found: *mut c_void = std::ptr::null_mut();
        let mut len = 0u32;
        let (language, codepage) = if VerQueryValueW(
            data.as_ptr().cast(),
            w!("\\VarFileInfo\\Translation"),
            &mut found,
            &mut len,
        )
        .as_bool()
            && len >= 4
            && !found.is_null()
        {
            let pair = found as *const u16;
            (*pair, *pair.add(1))
        } else {
            (0x0409, 0x04B0)
        };
        let key = HSTRING::from(format!(
            "\\StringFileInfo\\{language:04x}{codepage:04x}\\FileDescription"
        ));
        if !VerQueryValueW(data.as_ptr().cast(), &key, &mut found, &mut len).as_bool()
            || found.is_null()
            || len == 0
        {
            return None;
        }
        let units = std::slice::from_raw_parts(found as *const u16, len as usize);
        let text = String::from_utf16_lossy(units);
        Some(text.trim_end_matches('\0').trim().to_owned()).filter(|t| !t.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::computer::keys::parse_chord;

    fn vk(input: &INPUT) -> (u16, bool) {
        let ki = unsafe { input.Anonymous.ki };
        (ki.wVk.0, ki.dwFlags.0 & KEYEVENTF_KEYUP.0 != 0)
    }

    #[test]
    fn a_chord_presses_its_modifiers_around_its_key_and_releases_them_all() {
        let inputs = chord_inputs(parse_chord("Ctrl+Shift+Tab").unwrap());
        let keys: Vec<(u16, bool)> = inputs.iter().map(vk).collect();
        assert_eq!(
            keys,
            [
                (0x11, false),
                (0x10, false),
                (0x09, false),
                (0x09, true),
                (0x10, true),
                (0x11, true)
            ]
        );
        for input in &inputs {
            assert_eq!(
                unsafe { input.Anonymous.ki.dwExtraInfo },
                handy_keys::RAPHAEL_INPUT_MARKER
            );
        }
    }

    #[test]
    fn text_is_typed_as_unicode_and_a_line_break_is_enter() {
        let units: Vec<u16> = "七".encode_utf16().collect();
        let inputs = unit_inputs(&units);
        assert_eq!(inputs.len(), 2);
        let first = unsafe { inputs[0].Anonymous.ki };
        assert_eq!(first.wScan, '七' as u16);
        assert_ne!(first.dwFlags.0 & KEYEVENTF_UNICODE.0, 0);
        assert!(vk(&inputs[1]).1);
        let enter = enter_inputs();
        assert_eq!(
            [vk(&enter[0]), vk(&enter[1])],
            [(0x0D, false), (0x0D, true)]
        );
        let units: Vec<u16> = "𠮷".encode_utf16().collect();
        assert_eq!(unit_inputs(&units).len(), 4);
    }

    #[test]
    fn another_window_of_the_same_process_in_front_is_not_the_steps() {
        let (target, other_chrome, dialog) = (0x100, 0x200, 0x300);
        assert!(fronts(target, target, target, target));
        assert!(fronts(dialog, dialog, target, target));
        assert!(!fronts(other_chrome, other_chrome, other_chrome, target));
        assert!(!fronts(dialog, dialog, other_chrome, target));
        assert!(!fronts(0, 0, 0, target));
        assert!(!fronts(0, 0, 0, 0));
    }
}
