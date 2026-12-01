#[cfg(windows)]
fn frame_bits() -> u32 {
    use windows::Win32::UI::WindowsAndMessaging::{
        WS_CAPTION, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_SYSMENU, WS_THICKFRAME,
    };
    (WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX).0
}

#[cfg(windows)]
pub(crate) fn bare_style(style: u32) -> u32 {
    style & !frame_bits()
}

#[cfg(windows)]
const GUARD_ID: usize = 0x5241_5048;

#[cfg(windows)]
pub(crate) unsafe fn keep_bare(hwnd: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::UI::{
        Shell::SetWindowSubclass,
        WindowsAndMessaging::{
            GWL_STYLE, GetWindowLongPtrW, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            SWP_NOZORDER, SetWindowLongPtrW, SetWindowPos,
        },
    };

    unsafe {
        if !SetWindowSubclass(hwnd, Some(guard), GUARD_ID, 0).as_bool() {
            log::warn!("could not guard a passive window against a title bar");
        }
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        let bare = bare_style(style as u32);
        if style as u32 == bare {
            return false;
        }
        SetWindowLongPtrW(hwnd, GWL_STYLE, bare as i32 as isize);
        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
    true
}

#[cfg(windows)]
unsafe extern "system" fn guard(
    hwnd: windows::Win32::Foundation::HWND,
    message: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
    _id: usize,
    _data: usize,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::{
        Shell::DefSubclassProc,
        WindowsAndMessaging::{GWL_STYLE, STYLESTRUCT, WM_STYLECHANGING},
    };

    if message == WM_STYLECHANGING && wparam.0 as i32 == GWL_STYLE.0 && lparam.0 != 0 {
        let styles = unsafe { &mut *(lparam.0 as *mut STYLESTRUCT) };
        styles.styleNew = bare_style(styles.styleNew);
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use windows::{
        Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, GWL_STYLE, GetWindowLongPtrW, SetWindowLongPtrW,
                WINDOW_EX_STYLE, WS_CAPTION, WS_CLIPSIBLINGS, WS_OVERLAPPEDWINDOW, WS_POPUP,
                WS_SYSMENU, WS_VISIBLE,
            },
        },
        core::w,
    };

    fn window() -> HWND {
        unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!("Raphael frame test"),
                WS_OVERLAPPEDWINDOW | WS_CLIPSIBLINGS,
                0,
                0,
                120,
                80,
                None,
                None,
                None,
                None,
            )
        }
        .expect("a test window")
    }

    fn style(hwnd: HWND) -> u32 {
        unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) as u32 }
    }

    #[test]
    fn the_frame_bits_go_and_the_rest_of_the_style_stays() {
        let full = (WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPSIBLINGS | WS_POPUP).0;
        let bare = bare_style(full);
        assert_eq!(bare, (WS_VISIBLE | WS_CLIPSIBLINGS | WS_POPUP).0);
        assert_eq!(bare & (WS_CAPTION | WS_SYSMENU).0, 0);
        assert_eq!(bare_style(bare), bare, "it is done once");
        assert_eq!(bare_style(0), 0);
    }

    #[test]
    fn a_style_tao_writes_again_never_brings_the_title_bar_back() {
        let hwnd = window();
        assert_ne!(
            style(hwnd) & WS_CAPTION.0,
            0,
            "the test window starts with a title bar"
        );
        assert!(
            unsafe { keep_bare(hwnd) },
            "the first call changes the style"
        );
        assert_eq!(style(hwnd) & (WS_CAPTION | WS_SYSMENU).0, 0);
        assert!(
            !unsafe { keep_bare(hwnd) },
            "the second call has nothing to do"
        );
        unsafe {
            SetWindowLongPtrW(
                hwnd,
                GWL_STYLE,
                (WS_OVERLAPPEDWINDOW | WS_CLIPSIBLINGS).0 as isize,
            )
        };
        let after = style(hwnd);
        assert_eq!(after & (WS_CAPTION | WS_SYSMENU | WS_OVERLAPPEDWINDOW).0, 0);
        assert_ne!(
            after & WS_CLIPSIBLINGS.0,
            0,
            "the rest of what was written is kept"
        );
        unsafe { DestroyWindow(hwnd) }.expect("the test window goes");
    }
}
