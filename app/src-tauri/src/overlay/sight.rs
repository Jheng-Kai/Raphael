use super::{Placement, Rect};

const CLOAKED_APP: u32 = 0x1;
const CLOAKED_SHELL: u32 = 0x2;
const CLOAKED_INHERITED: u32 = 0x4;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Desktop {
    Current { tracked: bool },
    Elsewhere,
    Unknown(i32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Foreground {
    None,
    Overlay,
    Above,
    Below,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct WebviewSight {
    pub visible: bool,
    pub fitted: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Sight {
    pub visible: bool,
    pub minimized: bool,
    pub cloaked: Option<u32>,
    pub ex_style: u32,
    pub topmost: bool,
    pub passive: bool,
    pub alpha: Option<u8>,
    pub desktop: Desktop,
    pub rect: Rect,
    pub placement: Option<Placement>,
    pub over_emblem: u32,
    pub see_through: u32,
    pub foreground: Foreground,
    pub webview: Option<WebviewSight>,
}

impl Sight {
    fn placed(&self) -> Option<bool> {
        self.placement
            .map(|placement| placement.window == self.rect)
    }

    fn emblem_in_work_area(&self) -> Option<bool> {
        let centre = emblem_centre(self.rect, self.placement.map(|p| p.canvas));
        self.placement
            .map(|placement| contains(placement.work, centre))
    }
}

pub(super) fn emblem_centre(rect: Rect, canvas: Option<i32>) -> (i32, i32) {
    let side = canvas.unwrap_or(rect.h);
    (rect.x + rect.w - side / 2, rect.y + rect.h - side / 2)
}

pub(super) fn contains(rect: Rect, (x, y): (i32, i32)) -> bool {
    x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Problem {
    Hidden,
    Minimized,
    Cloaked(u32),
    NotTopmost,
    NotPassive,
    OnAnotherDesktop,
    Misplaced,
    OffWorkArea,
    Covered(u32),
    Faded(u8),
    Focused,
    WebviewHidden,
    WebviewUnfitted,
}

pub(super) fn problems(sight: &Sight) -> Vec<Problem> {
    let mut found = Vec::new();
    if !sight.visible {
        found.push(Problem::Hidden);
    }
    if sight.minimized {
        found.push(Problem::Minimized);
    }
    if let Some(flags) = sight.cloaked
        && flags != 0
    {
        found.push(Problem::Cloaked(flags));
    }
    if !sight.topmost {
        found.push(Problem::NotTopmost);
    }
    if !sight.passive {
        found.push(Problem::NotPassive);
    }
    if sight.desktop == Desktop::Elsewhere {
        found.push(Problem::OnAnotherDesktop);
    }
    if sight.placed() == Some(false) {
        found.push(Problem::Misplaced);
    }
    if sight.emblem_in_work_area() == Some(false) {
        found.push(Problem::OffWorkArea);
    }
    if sight.over_emblem > 0 {
        found.push(Problem::Covered(sight.over_emblem));
    }
    if let Some(alpha) = sight.alpha
        && alpha < u8::MAX
    {
        found.push(Problem::Faded(alpha));
    }
    if sight.foreground == Foreground::Overlay {
        found.push(Problem::Focused);
    }
    if let Some(webview) = sight.webview {
        if !webview.visible {
            found.push(Problem::WebviewHidden);
        }
        if !webview.fitted && !sight.minimized {
            found.push(Problem::WebviewUnfitted);
        }
    }
    found
}

impl Problem {
    fn text(self) -> String {
        match self {
            Problem::Hidden => "hidden".into(),
            Problem::Minimized => "minimized".into(),
            Problem::Cloaked(flags) => format!("cloaked by {}", cloakers(flags)),
            Problem::NotTopmost => "not topmost".into(),
            Problem::NotPassive => "without its passive style".into(),
            Problem::OnAnotherDesktop => "on another virtual desktop".into(),
            Problem::Misplaced => "not where it was placed".into(),
            Problem::OffWorkArea => "with the emblem off the work area".into(),
            Problem::Covered(count) => format!("under {count} window(s) over the emblem"),
            Problem::Faded(alpha) => format!("faded to alpha {alpha}"),
            Problem::Focused => "the foreground window".into(),
            Problem::WebviewHidden => "with its webview hidden".into(),
            Problem::WebviewUnfitted => "with its webview not filling it".into(),
        }
    }
}

fn cloakers(flags: u32) -> String {
    let mut who = Vec::new();
    if flags & CLOAKED_SHELL != 0 {
        who.push("the shell".to_owned());
    }
    if flags & CLOAKED_APP != 0 {
        who.push("the app".to_owned());
    }
    if flags & CLOAKED_INHERITED != 0 {
        who.push("its owner".to_owned());
    }
    let other = flags & !(CLOAKED_SHELL | CLOAKED_APP | CLOAKED_INHERITED);
    if other != 0 {
        who.push(format!("0x{other:X}"));
    }
    who.join(" and ")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Remedy {
    RestoreStyle,
    MoveToCurrentDesktop,
    Uncloak,
    ShowWithoutActivating,
    Reposition,
    ShowWebview,
    FitWebview,
    Raise,
}

pub(super) fn remedies(sight: &Sight) -> Vec<Remedy> {
    let mut remedies = Vec::new();
    if !sight.passive {
        remedies.push(Remedy::RestoreStyle);
    }
    if sight.desktop == Desktop::Elsewhere {
        remedies.push(Remedy::MoveToCurrentDesktop);
    }
    if sight.cloaked.is_some_and(|flags| flags & CLOAKED_APP != 0) {
        remedies.push(Remedy::Uncloak);
    }
    if !sight.visible || sight.minimized {
        remedies.push(Remedy::ShowWithoutActivating);
    }
    if sight.placed() == Some(false) {
        remedies.push(Remedy::Reposition);
    }
    if let Some(webview) = sight.webview {
        if !webview.visible {
            remedies.push(Remedy::ShowWebview);
        }
        if !webview.fitted && !sight.minimized {
            remedies.push(Remedy::FitWebview);
        }
    }
    remedies.push(Remedy::Raise);
    remedies
}

impl Remedy {
    fn text(self) -> &'static str {
        match self {
            Remedy::RestoreStyle => "putting back its passive style",
            Remedy::MoveToCurrentDesktop => "moving it to this virtual desktop",
            Remedy::Uncloak => "lifting its cloak",
            Remedy::ShowWithoutActivating => "showing it without activating it",
            Remedy::Reposition => "putting it back where it was placed",
            Remedy::ShowWebview => "showing its webview",
            Remedy::FitWebview => "fitting its webview to it",
            Remedy::Raise => "raising it to the top",
        }
    }
}

fn yes_no(value: bool) -> &'static str {
    if value { "yes" } else { "no" }
}

fn known(value: Option<bool>) -> &'static str {
    value.map_or("unknown", yes_no)
}

fn rect_text(rect: Rect) -> String {
    format!("{},{} {}x{}", rect.x, rect.y, rect.w, rect.h)
}

pub(super) fn state_line(sight: &Sight) -> String {
    let cloaked = match sight.cloaked {
        None => "unknown".to_owned(),
        Some(0) => "no".to_owned(),
        Some(flags) => {
            let mut who = Vec::new();
            for (flag, name) in [
                (CLOAKED_SHELL, "shell"),
                (CLOAKED_APP, "app"),
                (CLOAKED_INHERITED, "inherited"),
            ] {
                if flags & flag != 0 {
                    who.push(name.to_owned());
                }
            }
            let other = flags & !(CLOAKED_SHELL | CLOAKED_APP | CLOAKED_INHERITED);
            if other != 0 {
                who.push(format!("0x{other:X}"));
            }
            who.join("+")
        }
    };
    let alpha = sight
        .alpha
        .map_or_else(|| "none".to_owned(), |alpha| alpha.to_string());
    let desktop = match sight.desktop {
        Desktop::Current { tracked: true } => "current(tracked)".to_owned(),
        Desktop::Current { tracked: false } => "current(untracked)".to_owned(),
        Desktop::Elsewhere => "elsewhere".to_owned(),
        Desktop::Unknown(code) => format!("unknown(0x{:08X})", code as u32),
    };
    let work = sight.placement.map_or_else(
        || "unknown".to_owned(),
        |placement| rect_text(placement.work),
    );
    let foreground = match sight.foreground {
        Foreground::None => "none",
        Foreground::Overlay => "overlay",
        Foreground::Above => "above",
        Foreground::Below => "below",
        Foreground::Unknown => "unknown",
    };
    let webview = match sight.webview {
        None => "unknown".to_owned(),
        Some(webview) => format!(
            "{},{}",
            if webview.visible { "visible" } else { "hidden" },
            if webview.fitted { "fitted" } else { "unfitted" }
        ),
    };
    format!(
        "visible={} minimized={} cloaked={cloaked} topmost={} passive={} ex_style=0x{:08X} \
         alpha={alpha} desktop={desktop} rect={} placed={} work={work} emblem_in_work={} \
         over_emblem={} see_through={} foreground={foreground} webview={webview}",
        yes_no(sight.visible),
        yes_no(sight.minimized),
        yes_no(sight.topmost),
        yes_no(sight.passive),
        sight.ex_style,
        rect_text(sight.rect),
        known(sight.placed()),
        known(sight.emblem_in_work_area()),
        sight.over_emblem,
        sight.see_through,
    )
}

pub(super) fn problems_text(problems: &[Problem]) -> String {
    problems
        .iter()
        .map(|problem| problem.text())
        .collect::<Vec<_>>()
        .join(", ")
}

pub(super) fn remedies_text(remedies: &[Remedy]) -> String {
    remedies
        .iter()
        .map(|remedy| remedy.text())
        .collect::<Vec<_>>()
        .join(", ")
}

fn took(elapsed: std::time::Duration) -> String {
    format!("{:.1} ms", elapsed.as_secs_f64() * 1000.0)
}

#[cfg(windows)]
pub(super) use native::check;

#[cfg(not(windows))]
pub(super) fn check(_window: &tauri::WebviewWindow, _hwnd: isize, _placement: Option<Placement>) {}

#[cfg(windows)]
mod native {
    use std::{
        cell::{Cell, RefCell},
        ffi::c_void,
        mem::ManuallyDrop,
        time::Instant,
    };

    use tauri::WebviewWindow;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
    use windows::{
        Win32::{
            Foundation::{HWND, POINT, RECT},
            Graphics::{
                Dwm::{DWMWA_CLOAK, DWMWA_CLOAKED, DwmGetWindowAttribute, DwmSetWindowAttribute},
                Gdi::ClientToScreen,
            },
            System::Com::{CLSCTX_ALL, CoCreateInstance},
            UI::{
                Shell::{IVirtualDesktopManager, VirtualDesktopManager},
                WindowsAndMessaging::{
                    GW_HWNDNEXT, GW_HWNDPREV, GWL_EXSTYLE, GWL_STYLE, GetClientRect,
                    GetForegroundWindow, GetLayeredWindowAttributes, GetTopWindow, GetWindow,
                    GetWindowLongPtrW, GetWindowRect, HWND_TOPMOST, IsIconic, IsWindowVisible,
                    LAYERED_WINDOW_ATTRIBUTES_FLAGS, LWA_ALPHA, SW_SHOWNOACTIVATE, SWP_NOACTIVATE,
                    SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, SetWindowPos,
                    ShowWindow, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_VISIBLE,
                },
            },
        },
        core::{BOOL, GUID},
    };

    use super::{
        Desktop, Foreground, Remedy, Sight, WebviewSight, contains, emblem_centre, problems,
        problems_text, remedies, remedies_text, state_line, took,
    };
    use crate::overlay::{Placement, Rect, hresult, passive_ex_style, restore_passive_style};

    const WALK_MAX: usize = 1024;

    thread_local! {
        static DESKTOPS: RefCell<Option<ManuallyDrop<IVirtualDesktopManager>>> =
            const { RefCell::new(None) };
        static CHECKING: Cell<bool> = const { Cell::new(false) };
    }

    const _: () = assert!(!std::mem::needs_drop::<
        RefCell<Option<ManuallyDrop<IVirtualDesktopManager>>>,
    >());

    fn keep_desktops(manager: Option<IVirtualDesktopManager>) {
        let previous = DESKTOPS.replace(manager.map(ManuallyDrop::new));
        drop(previous.map(ManuallyDrop::into_inner));
    }

    struct Checking;

    impl Checking {
        fn start() -> Option<Self> {
            (!CHECKING.replace(true)).then_some(Checking)
        }
    }

    impl Drop for Checking {
        fn drop(&mut self) {
            CHECKING.set(false);
        }
    }

    pub(in crate::overlay) fn check(
        window: &WebviewWindow,
        hwnd: isize,
        placement: Option<Placement>,
        visible: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) {
        let posted = window.with_webview(move |webview| {
            if !visible.load(std::sync::atomic::Ordering::Acquire) {
                return;
            }
            let Some(_checking) = Checking::start() else {
                log::debug!("overlay: a window check is already running");
                return;
            };
            let started = Instant::now();
            let controller = webview.controller();
            let hwnd = HWND(hwnd as *mut c_void);
            let sight = unsafe { look(hwnd, placement, Some(&controller)) };
            let wrong = problems(&sight);
            let remedies = remedies(&sight);
            unsafe { apply(hwnd, placement, &controller, &remedies) };
            let elapsed = took(started.elapsed());
            if wrong.is_empty() {
                log::debug!("overlay: window check in {elapsed}: {}", state_line(&sight));
                return;
            }
            log::info!(
                "overlay: the window may be out of sight ({}); {} (in {elapsed}). It was: {}",
                problems_text(&wrong),
                remedies_text(&remedies),
                state_line(&sight)
            );
            let after = unsafe { look(hwnd, placement, Some(&controller)) };
            log::info!("overlay: after that, it is: {}", state_line(&after));
        });
        if let Err(err) = posted {
            log::warn!("could not check whether the overlay window can be seen: {err}");
        }
    }

    unsafe fn apply(
        hwnd: HWND,
        placement: Option<Placement>,
        controller: &ICoreWebView2Controller,
        remedies: &[Remedy],
    ) {
        for &remedy in remedies {
            let done = unsafe {
                match remedy {
                    Remedy::RestoreStyle => {
                        restore_passive_style(hwnd);
                        Ok(())
                    }
                    Remedy::MoveToCurrentDesktop => move_to_current_desktop(hwnd),
                    Remedy::Uncloak => {
                        let off = BOOL(0);
                        DwmSetWindowAttribute(
                            hwnd,
                            DWMWA_CLOAK,
                            (&raw const off).cast(),
                            size_of::<BOOL>() as u32,
                        )
                        .map_err(|err| hresult(&err))
                    }
                    Remedy::ShowWithoutActivating => {
                        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                        Ok(())
                    }
                    Remedy::Reposition => match placement {
                        Some(placement) => {
                            let to = placement.window;
                            SetWindowPos(
                                hwnd,
                                None,
                                to.x,
                                to.y,
                                to.w,
                                to.h,
                                SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                            )
                            .map_err(|err| hresult(&err))
                        }
                        None => Ok(()),
                    },
                    Remedy::ShowWebview => {
                        controller.SetIsVisible(true).map_err(|err| hresult(&err))
                    }
                    Remedy::FitWebview => fit_webview(hwnd, controller),
                    Remedy::Raise => SetWindowPos(
                        hwnd,
                        Some(HWND_TOPMOST),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                    )
                    .map_err(|err| hresult(&err)),
                }
            };
            if let Err(err) = done {
                log::info!("overlay: {} did not work: {err}", remedy.text());
            }
        }
        if unsafe { restore_passive_style(hwnd) } {
            log::info!("overlay: the window lost its passive style while it was put right");
        }
    }

    unsafe fn look(
        hwnd: HWND,
        placement: Option<Placement>,
        controller: Option<&ICoreWebView2Controller>,
    ) -> Sight {
        unsafe {
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let rect = window_rect(hwnd).unwrap_or(Rect {
                x: 0,
                y: 0,
                w: 0,
                h: 0,
            });
            let above = look_above(hwnd, emblem_centre(rect, placement.map(|p| p.canvas)));
            Sight {
                visible: IsWindowVisible(hwnd).as_bool(),
                minimized: IsIconic(hwnd).as_bool(),
                cloaked: cloaked(hwnd),
                ex_style: ex_style as u32,
                topmost: ex_style & WS_EX_TOPMOST.0 as isize != 0,
                passive: passive_ex_style(ex_style) == ex_style,
                alpha: layered_alpha(hwnd),
                desktop: desktop(hwnd),
                rect,
                placement,
                over_emblem: above.covering,
                see_through: above.see_through,
                foreground: above.foreground,
                webview: controller.and_then(|controller| webview_sight(hwnd, controller)),
            }
        }
    }

    struct Above {
        covering: u32,
        see_through: u32,
        foreground: Foreground,
    }

    unsafe fn look_above(hwnd: HWND, centre: (i32, i32)) -> Above {
        unsafe {
            let foreground = GetForegroundWindow();
            let mut covering = 0;
            let mut see_through = 0;
            let mut foreground_above = false;
            let mut walked_all = false;
            let mut next = GetWindow(hwnd, GW_HWNDPREV);
            for _ in 0..WALK_MAX {
                let Ok(other) = next else {
                    walked_all = true;
                    break;
                };
                if other == foreground {
                    foreground_above = true;
                }
                if IsWindowVisible(other).as_bool()
                    && cloaked(other).unwrap_or(0) == 0
                    && window_rect(other).is_some_and(|rect| contains(rect, centre))
                {
                    if GetWindowLongPtrW(other, GWL_EXSTYLE) & WS_EX_TRANSPARENT.0 as isize != 0 {
                        see_through += 1;
                    } else {
                        covering += 1;
                    }
                }
                next = GetWindow(other, GW_HWNDPREV);
            }
            let foreground = if foreground.is_invalid() {
                Foreground::None
            } else if foreground == hwnd {
                Foreground::Overlay
            } else if foreground_above {
                Foreground::Above
            } else if walked_all {
                Foreground::Below
            } else {
                Foreground::Unknown
            };
            Above {
                covering,
                see_through,
                foreground,
            }
        }
    }

    unsafe fn window_rect(hwnd: HWND) -> Option<Rect> {
        let mut rect = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut rect) }.ok()?;
        Some(Rect {
            x: rect.left,
            y: rect.top,
            w: rect.right - rect.left,
            h: rect.bottom - rect.top,
        })
    }

    unsafe fn cloaked(hwnd: HWND) -> Option<u32> {
        let mut cloaked = 0u32;
        unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                (&raw mut cloaked).cast(),
                size_of::<u32>() as u32,
            )
        }
        .ok()?;
        Some(cloaked)
    }

    unsafe fn layered_alpha(hwnd: HWND) -> Option<u8> {
        let mut alpha = 0u8;
        let mut flags = LAYERED_WINDOW_ATTRIBUTES_FLAGS::default();
        unsafe {
            GetLayeredWindowAttributes(hwnd, None, Some(&raw mut alpha), Some(&raw mut flags))
        }
        .ok()?;
        (flags.0 & LWA_ALPHA.0 != 0).then_some(alpha)
    }

    fn desktops() -> windows::core::Result<IVirtualDesktopManager> {
        if let Some(manager) = DESKTOPS.with_borrow(|kept| kept.as_deref().cloned()) {
            return Ok(manager);
        }
        let manager: IVirtualDesktopManager =
            unsafe { CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_ALL) }?;
        keep_desktops(Some(manager.clone()));
        Ok(manager)
    }

    fn desktop(hwnd: HWND) -> Desktop {
        let manager = match desktops() {
            Ok(manager) => manager,
            Err(err) => return Desktop::Unknown(err.code().0),
        };
        match unsafe { manager.IsWindowOnCurrentVirtualDesktop(hwnd) } {
            Ok(on) if on.as_bool() => Desktop::Current {
                tracked: desktop_id(&manager, hwnd).is_some(),
            },
            Ok(_) => Desktop::Elsewhere,
            Err(err) => {
                keep_desktops(None);
                Desktop::Unknown(err.code().0)
            }
        }
    }

    fn desktop_id(manager: &IVirtualDesktopManager, hwnd: HWND) -> Option<GUID> {
        unsafe { manager.GetWindowDesktopId(hwnd) }
            .ok()
            .filter(|id| *id != GUID::zeroed())
    }

    fn move_to_current_desktop(hwnd: HWND) -> Result<(), String> {
        let manager = desktops().map_err(|err| hresult(&err))?;
        let Some(id) = (unsafe { current_desktop(&manager, hwnd) }) else {
            return Err("no window on this desktop says which desktop it is".into());
        };
        unsafe { manager.MoveWindowToDesktop(hwnd, &id) }.map_err(|err| hresult(&err))
    }

    unsafe fn current_desktop(manager: &IVirtualDesktopManager, overlay: HWND) -> Option<GUID> {
        let here = |window: HWND| -> Option<GUID> {
            let on = unsafe { manager.IsWindowOnCurrentVirtualDesktop(window) }.ok()?;
            if on.as_bool() {
                desktop_id(manager, window)
            } else {
                None
            }
        };
        unsafe {
            let foreground = GetForegroundWindow();
            if !foreground.is_invalid()
                && foreground != overlay
                && let Some(id) = here(foreground)
            {
                return Some(id);
            }
            let mut next = GetTopWindow(None);
            for _ in 0..WALK_MAX {
                let Ok(window) = next else {
                    break;
                };
                if window != overlay
                    && IsWindowVisible(window).as_bool()
                    && cloaked(window) == Some(0)
                    && let Some(id) = here(window)
                {
                    return Some(id);
                }
                next = GetWindow(window, GW_HWNDNEXT);
            }
        }
        None
    }

    unsafe fn fit_webview(hwnd: HWND, controller: &ICoreWebView2Controller) -> Result<(), String> {
        unsafe {
            let (width, height) = client_size(hwnd).ok_or("the window has no client area")?;
            controller
                .SetBounds(RECT {
                    left: 0,
                    top: 0,
                    right: width,
                    bottom: height,
                })
                .map_err(|err| hresult(&err))?;
            let host = host_window(controller).ok_or("the webview has no host window")?;
            SetWindowPos(
                host,
                None,
                0,
                0,
                width,
                height,
                SWP_NOZORDER | SWP_NOACTIVATE,
            )
            .map_err(|err| hresult(&err))
        }
    }

    unsafe fn host_window(controller: &ICoreWebView2Controller) -> Option<HWND> {
        let mut host = HWND::default();
        unsafe { controller.ParentWindow(&mut host) }.ok()?;
        (!host.is_invalid()).then_some(host)
    }

    unsafe fn client_size(hwnd: HWND) -> Option<(i32, i32)> {
        let mut client = RECT::default();
        unsafe { GetClientRect(hwnd, &mut client) }.ok()?;
        Some((client.right - client.left, client.bottom - client.top))
    }

    unsafe fn webview_sight(
        hwnd: HWND,
        controller: &ICoreWebView2Controller,
    ) -> Option<WebviewSight> {
        unsafe {
            let mut visible = BOOL::default();
            controller.IsVisible(&mut visible).ok()?;
            let mut bounds = RECT::default();
            controller.Bounds(&mut bounds).ok()?;
            let (width, height) = client_size(hwnd)?;
            let host = host_window(controller)?;
            let mut corner = POINT::default();
            if !ClientToScreen(hwnd, &mut corner).as_bool() {
                return None;
            }
            let host_rect = window_rect(host)?;
            let shown = GetWindowLongPtrW(host, GWL_STYLE) & WS_VISIBLE.0 as isize != 0;
            let fitted = bounds
                == RECT {
                    left: 0,
                    top: 0,
                    right: width,
                    bottom: height,
                }
                && host_rect
                    == Rect {
                        x: corner.x,
                        y: corner.y,
                        w: width,
                        h: height,
                    }
                && shown;
            Some(WebviewSight {
                visible: visible.as_bool(),
                fitted,
            })
        }
    }

    #[cfg(test)]
    mod tests {
        use windows::{
            Win32::{
                System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize},
                UI::WindowsAndMessaging::{
                    CreateWindowExW, DestroyWindow, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
                },
            },
            core::{PCWSTR, w},
        };

        use super::*;

        #[test]
        #[ignore = "needs a Windows desktop session with an app window open; run it by hand"]
        fn the_check_reads_a_tool_window_that_was_never_shown() {
            let (sight, this_desktop) = unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
                let hwnd = CreateWindowExW(
                    WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    w!("STATIC"),
                    PCWSTR::null(),
                    WS_POPUP,
                    -32000,
                    -32000,
                    10,
                    10,
                    None,
                    None,
                    None,
                    None,
                )
                .unwrap();
                let sight = look(hwnd, None, None);
                let this_desktop = current_desktop(&desktops().unwrap(), hwnd);
                DestroyWindow(hwnd).unwrap();
                keep_desktops(None);
                CoUninitialize();
                (sight, this_desktop)
            };
            println!("{}", state_line(&sight));
            assert!(!sight.visible && !sight.minimized);
            assert_eq!(sight.cloaked, Some(0));
            assert!(sight.passive && !sight.topmost);
            assert_eq!(sight.alpha, None);
            assert_eq!(sight.desktop, Desktop::Current { tracked: false });
            assert_eq!(sight.webview, None);
            assert!(this_desktop.is_some());
        }

        const EXIT_CHILD: &str = "RAPHAEL_TEST_SIGHT_EXIT_CHILD";

        #[test]
        fn exit_after_a_check_entry() {
            if std::env::var_os(EXIT_CHILD).is_none() {
                return;
            }
            unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
                let hwnd = CreateWindowExW(
                    WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    w!("STATIC"),
                    PCWSTR::null(),
                    WS_POPUP,
                    -32000,
                    -32000,
                    10,
                    10,
                    None,
                    None,
                    None,
                    None,
                )
                .unwrap();
                match desktop(hwnd) {
                    Desktop::Unknown(code) => {
                        println!("\nNO_SHELL {code:#x}");
                    }
                    seen => println!("\nCHECKED {seen:?}"),
                }
            }
            std::process::exit(0);
        }

        #[test]
        fn the_process_exits_after_a_check() {
            use std::process::{Command, Stdio};
            use std::time::{Duration, Instant};

            let mut child = Command::new(std::env::current_exe().unwrap())
                .args([
                    "overlay::sight::native::tests::exit_after_a_check_entry",
                    "--exact",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .env(EXIT_CHILD, "1")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let deadline = Instant::now() + Duration::from_secs(20);
            let status = loop {
                if let Some(status) = child.try_wait().unwrap() {
                    break Some(status);
                }
                if Instant::now() > deadline {
                    break None;
                }
                std::thread::sleep(Duration::from_millis(50));
            };
            let Some(status) = status else {
                let _ = child.kill();
                let _ = child.wait();
                panic!("the process did not exit within 20 s of std::process::exit");
            };
            let mut output = String::new();
            std::io::Read::read_to_string(&mut child.stdout.take().unwrap(), &mut output).unwrap();
            println!("{output}");
            assert!(status.success(), "{status}: {output}");
            assert!(
                output.contains("CHECKED") || output.contains("NO_SHELL"),
                "the child did not run the check: {output}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn in_sight() -> Sight {
        let placement = super::super::placement(
            Rect {
                x: 0,
                y: 0,
                w: 1920,
                h: 1032,
            },
            150,
            1.0,
        );
        Sight {
            visible: true,
            minimized: false,
            cloaked: Some(0),
            ex_style: 0x0808_00AC,
            topmost: true,
            passive: true,
            alpha: None,
            desktop: Desktop::Current { tracked: false },
            rect: placement.window,
            placement: Some(placement),
            over_emblem: 0,
            see_through: 0,
            foreground: Foreground::Below,
            webview: Some(WebviewSight {
                visible: true,
                fitted: true,
            }),
        }
    }

    #[test]
    fn a_window_in_sight_has_nothing_wrong() {
        assert_eq!(problems(&in_sight()), []);
    }

    #[test]
    fn the_emblem_centre_is_the_middle_of_the_canvas_in_the_corner() {
        let sight = in_sight();
        assert_eq!(emblem_centre(sight.rect, Some(195)), (1828, 946));
        assert_eq!(sight.emblem_in_work_area(), Some(true));
        assert_eq!(emblem_centre(sight.rect, None), (1925 - 117, 1043 - 117));
    }

    #[test]
    fn a_point_on_the_right_or_bottom_edge_is_outside() {
        let rect = Rect {
            x: 10,
            y: 20,
            w: 100,
            h: 50,
        };
        assert!(contains(rect, (10, 20)));
        assert!(contains(rect, (109, 69)));
        assert!(!contains(rect, (110, 40)));
        assert!(!contains(rect, (50, 70)));
        assert!(!contains(rect, (9, 40)));
    }

    type Spoil = fn(&mut Sight);

    #[test]
    fn each_way_of_being_out_of_sight_is_found() {
        let cases: [(Spoil, Problem); 12] = [
            (|s| s.visible = false, Problem::Hidden),
            (|s| s.minimized = true, Problem::Minimized),
            (
                |s| s.cloaked = Some(CLOAKED_SHELL),
                Problem::Cloaked(CLOAKED_SHELL),
            ),
            (|s| s.topmost = false, Problem::NotTopmost),
            (|s| s.passive = false, Problem::NotPassive),
            (
                |s| s.desktop = Desktop::Elsewhere,
                Problem::OnAnotherDesktop,
            ),
            (|s| s.rect.x -= 300, Problem::Misplaced),
            (|s| s.over_emblem = 2, Problem::Covered(2)),
            (|s| s.alpha = Some(0), Problem::Faded(0)),
            (|s| s.foreground = Foreground::Overlay, Problem::Focused),
            (
                |s| {
                    s.webview = Some(WebviewSight {
                        visible: false,
                        fitted: true,
                    })
                },
                Problem::WebviewHidden,
            ),
            (
                |s| {
                    s.webview = Some(WebviewSight {
                        visible: true,
                        fitted: false,
                    })
                },
                Problem::WebviewUnfitted,
            ),
        ];
        for (spoil, problem) in cases {
            let mut sight = in_sight();
            spoil(&mut sight);
            assert_eq!(problems(&sight), [problem], "{sight:?}");
        }
    }

    #[test]
    fn a_window_moved_off_the_screen_is_misplaced_and_off_the_work_area() {
        let mut sight = in_sight();
        sight.rect.x = 2400;
        assert_eq!(problems(&sight), [Problem::Misplaced, Problem::OffWorkArea]);
    }

    #[test]
    fn what_cannot_be_known_is_not_a_problem() {
        let mut sight = in_sight();
        sight.cloaked = None;
        sight.desktop = Desktop::Unknown(0x8007_06BA_u32 as i32);
        sight.placement = None;
        sight.foreground = Foreground::Unknown;
        sight.webview = None;
        assert_eq!(problems(&sight), []);
    }

    #[test]
    fn see_through_overlays_above_and_an_opaque_alpha_are_not_a_problem() {
        let mut sight = in_sight();
        sight.see_through = 3;
        sight.alpha = Some(255);
        sight.foreground = Foreground::Above;
        assert_eq!(problems(&sight), []);
    }

    #[test]
    fn a_minimized_window_does_not_also_complain_that_its_webview_does_not_fill_it() {
        let mut sight = in_sight();
        sight.minimized = true;
        sight.rect = Rect {
            x: -32000,
            y: -32000,
            w: 160,
            h: 28,
        };
        sight.webview = Some(WebviewSight {
            visible: true,
            fitted: false,
        });
        assert_eq!(
            problems(&sight),
            [Problem::Minimized, Problem::Misplaced, Problem::OffWorkArea]
        );
    }

    #[test]
    fn the_state_line_is_numbers_and_fixed_words() {
        assert_eq!(
            state_line(&in_sight()),
            "visible=yes minimized=no cloaked=no topmost=yes passive=yes ex_style=0x080800AC \
             alpha=none desktop=current(untracked) rect=1385,808 540x235 placed=yes \
             work=0,0 1920x1032 emblem_in_work=yes over_emblem=0 see_through=0 \
             foreground=below webview=visible,fitted"
        );
        let mut sight = in_sight();
        sight.cloaked = Some(CLOAKED_SHELL | CLOAKED_APP | 0x10);
        sight.alpha = Some(0);
        sight.desktop = Desktop::Unknown(0x8002_802B_u32 as i32);
        sight.placement = None;
        sight.foreground = Foreground::Overlay;
        sight.webview = None;
        assert_eq!(
            state_line(&sight),
            "visible=yes minimized=no cloaked=shell+app+0x10 topmost=yes passive=yes \
             ex_style=0x080800AC alpha=0 desktop=unknown(0x8002802B) rect=1385,808 540x235 \
             placed=unknown work=unknown emblem_in_work=unknown over_emblem=0 see_through=0 \
             foreground=overlay webview=unknown"
        );
    }

    #[test]
    fn the_problems_read_as_a_list() {
        assert_eq!(
            problems_text(&[
                Problem::OnAnotherDesktop,
                Problem::Cloaked(CLOAKED_SHELL | CLOAKED_INHERITED),
                Problem::Covered(1),
            ]),
            "on another virtual desktop, cloaked by the shell and its owner, \
             under 1 window(s) over the emblem"
        );
        assert_eq!(
            problems_text(&[Problem::Cloaked(CLOAKED_APP | 0x20)]),
            "cloaked by the app and 0x20"
        );
    }

    #[test]
    fn a_window_in_sight_is_only_raised() {
        assert_eq!(remedies(&in_sight()), [Remedy::Raise]);
    }

    #[test]
    fn each_way_of_being_out_of_sight_gets_its_remedy() {
        use Remedy::*;
        let cases: [(Spoil, &[Remedy]); 14] = [
            (|s| s.visible = false, &[ShowWithoutActivating, Raise]),
            (|s| s.cloaked = Some(CLOAKED_APP), &[Uncloak, Raise]),
            (|s| s.passive = false, &[RestoreStyle, Raise]),
            (
                |s| s.desktop = Desktop::Elsewhere,
                &[MoveToCurrentDesktop, Raise],
            ),
            (|s| s.rect.x -= 300, &[Reposition, Raise]),
            (
                |s| {
                    s.webview = Some(WebviewSight {
                        visible: false,
                        fitted: true,
                    })
                },
                &[ShowWebview, Raise],
            ),
            (
                |s| {
                    s.webview = Some(WebviewSight {
                        visible: true,
                        fitted: false,
                    })
                },
                &[FitWebview, Raise],
            ),
            (|s| s.topmost = false, &[Raise]),
            (|s| s.over_emblem = 1, &[Raise]),
            (|s| s.cloaked = Some(CLOAKED_SHELL), &[Raise]),
            (|s| s.cloaked = Some(CLOAKED_INHERITED), &[Raise]),
            (|s| s.alpha = Some(0), &[Raise]),
            (|s| s.foreground = Foreground::Overlay, &[Raise]),
            (
                |s| {
                    let placement = s.placement.as_mut().unwrap();
                    placement.work.w = 1000;
                },
                &[Raise],
            ),
        ];
        for (spoil, expected) in cases {
            let mut sight = in_sight();
            spoil(&mut sight);
            assert_eq!(remedies(&sight), expected, "{sight:?}");
            assert!(!problems(&sight).is_empty(), "{sight:?}");
        }
    }

    #[test]
    fn the_style_comes_back_first_and_the_raise_comes_last() {
        let mut sight = in_sight();
        sight.passive = false;
        sight.desktop = Desktop::Elsewhere;
        sight.cloaked = Some(CLOAKED_APP | CLOAKED_SHELL);
        sight.visible = false;
        sight.rect.y += 40;
        sight.webview = Some(WebviewSight {
            visible: false,
            fitted: false,
        });
        assert_eq!(
            remedies(&sight),
            [
                Remedy::RestoreStyle,
                Remedy::MoveToCurrentDesktop,
                Remedy::Uncloak,
                Remedy::ShowWithoutActivating,
                Remedy::Reposition,
                Remedy::ShowWebview,
                Remedy::FitWebview,
                Remedy::Raise,
            ]
        );
    }

    #[test]
    fn a_minimized_window_is_restored_and_put_back_and_wry_fits_its_webview() {
        let mut sight = in_sight();
        sight.minimized = true;
        sight.rect = Rect {
            x: -32000,
            y: -32000,
            w: 160,
            h: 28,
        };
        sight.webview = Some(WebviewSight {
            visible: true,
            fitted: false,
        });
        assert_eq!(
            remedies(&sight),
            [
                Remedy::ShowWithoutActivating,
                Remedy::Reposition,
                Remedy::Raise
            ]
        );
    }

    #[test]
    fn what_cannot_be_known_is_left_alone() {
        let mut sight = in_sight();
        sight.cloaked = None;
        sight.desktop = Desktop::Unknown(0x8007_06BA_u32 as i32);
        sight.placement = None;
        sight.foreground = Foreground::Unknown;
        sight.webview = None;
        assert_eq!(remedies(&sight), [Remedy::Raise]);
    }

    #[test]
    fn the_remedies_read_as_a_list() {
        assert_eq!(
            remedies_text(&[Remedy::MoveToCurrentDesktop, Remedy::Raise]),
            "moving it to this virtual desktop, raising it to the top"
        );
    }

    #[test]
    fn nothing_in_the_check_can_activate_the_window() {
        let source = include_str!("sight.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        for call in [
            "SetForegroundWindow",
            "SetActiveWindow",
            "SetFocus",
            "BringWindowToTop",
            "SwitchToThisWindow",
            "SW_SHOWNORMAL",
            "SW_RESTORE",
            "SW_SHOWDEFAULT",
        ] {
            assert!(!production.contains(call), "the check calls {call}");
        }
        let moves: Vec<&str> = production.split("SetWindowPos(").skip(1).collect();
        assert!(
            moves.len() >= 3,
            "the raise, the reposition and the webview"
        );
        for after in moves {
            let call: String = after.chars().take(300).collect();
            assert!(call.contains("SWP_NOACTIVATE"), "SetWindowPos({call}");
        }
        let shows: Vec<&str> = production.split("ShowWindow(").skip(1).collect();
        assert!(!shows.is_empty());
        for after in shows {
            let call: String = after.chars().take(40).collect();
            assert!(call.contains("SW_SHOWNOACTIVATE"), "ShowWindow({call}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn the_cloak_flags_are_the_ones_dwm_uses() {
        use windows::Win32::Graphics::Dwm::{
            DWM_CLOAKED_APP, DWM_CLOAKED_INHERITED, DWM_CLOAKED_SHELL,
        };

        assert_eq!(CLOAKED_APP, DWM_CLOAKED_APP);
        assert_eq!(CLOAKED_SHELL, DWM_CLOAKED_SHELL);
        assert_eq!(CLOAKED_INHERITED, DWM_CLOAKED_INHERITED);
    }

    #[test]
    fn the_check_never_reads_a_title_or_the_name_of_an_app() {
        let source = include_str!("sight.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        for call in [
            "GetWindowText",
            "InternalGetWindowText",
            "GetClassName",
            "RealGetWindowClass",
            "GetWindowModuleFileName",
            "GetModuleFileName",
            "QueryFullProcessImageName",
            "GetProcessImageFileName",
            "GetWindowThreadProcessId",
        ] {
            assert!(!production.contains(call), "the check calls {call}");
        }
    }
}
