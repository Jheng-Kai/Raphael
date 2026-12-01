use std::ffi::c_void;
use std::sync::OnceLock;

use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
use objc2::{class, msg_send, sel};
use tauri::WebviewWindow;

const PANEL_CLASS: &std::ffi::CStr = c"RaphaelPassivePanel";

const NONACTIVATING_PANEL: usize = 1 << 7;
const COLLECTION_BEHAVIOR: usize = (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8);
const STATUS_WINDOW_LEVEL: isize = 25;

unsafe extern "C" {
    fn object_setClass(object: *mut AnyObject, class: *const AnyClass) -> *const AnyClass;
}

extern "C-unwind" fn never(_this: &AnyObject, _cmd: Sel) -> Bool {
    Bool::NO
}

fn panel_class() -> &'static AnyClass {
    static CLASS: OnceLock<&'static AnyClass> = OnceLock::new();
    CLASS.get_or_init(|| {
        if let Some(class) = AnyClass::get(PANEL_CLASS) {
            return class;
        }
        let mut builder = ClassBuilder::new(PANEL_CLASS, class!(NSPanel))
            .expect("the passive panel class is registered once");
        builder.add_ivar::<Bool>(c"focusable");
        unsafe {
            builder.add_method(
                sel!(canBecomeKeyWindow),
                never as extern "C-unwind" fn(_, _) -> _,
            );
            builder.add_method(
                sel!(canBecomeMainWindow),
                never as extern "C-unwind" fn(_, _) -> _,
            );
        }
        builder.register()
    })
}

pub fn make_passive(window: &WebviewWindow) {
    let ns_window = match window.ns_window() {
        Ok(pointer) => pointer as usize,
        Err(err) => {
            log::warn!("no native window for a passive window: {err}");
            return;
        }
    };
    let change = window.run_on_main_thread(move || {
        unsafe { passive(ns_window as *mut c_void) };
    });
    if let Err(err) = change {
        log::warn!("could not make a window passive: {err}");
    }
}

unsafe fn passive(ns_window: *mut c_void) {
    let window = ns_window.cast::<AnyObject>();
    let panel = panel_class();
    unsafe {
        let current: &AnyClass = (*window).class();
        if !std::ptr::eq(current, panel) {
            if current.instance_size() != panel.instance_size() {
                log::warn!(
                    "a passive window stays an ordinary window: its class {} is {} bytes, the panel {}",
                    current.name().to_string_lossy(),
                    current.instance_size(),
                    panel.instance_size()
                );
                return;
            }
            object_setClass(window, panel);
        }
        let style: usize = msg_send![&*window, styleMask];
        if style & NONACTIVATING_PANEL == 0 {
            let () = msg_send![&*window, setStyleMask: style | NONACTIVATING_PANEL];
        }
        let () = msg_send![&*window, setCollectionBehavior: COLLECTION_BEHAVIOR];
        let () = msg_send![&*window, setFloatingPanel: Bool::YES];
        let () = msg_send![&*window, setLevel: STATUS_WINDOW_LEVEL];
        let () = msg_send![&*window, setHidesOnDeactivate: Bool::NO];
        let () = msg_send![&*window, setBecomesKeyOnlyIfNeeded: Bool::YES];
        let () = msg_send![&*window, setWorksWhenModal: Bool::YES];
        let () = msg_send![&*window, setHasShadow: Bool::NO];
        let () = msg_send![&*window, setOpaque: Bool::NO];
    }
}

pub fn keep_in_front(window: &WebviewWindow) {
    let ns_window = match window.ns_window() {
        Ok(pointer) => pointer as usize,
        Err(_) => return,
    };
    let _ = window.run_on_main_thread(move || {
        let window = ns_window as *mut AnyObject;
        unsafe {
            let visible: Bool = msg_send![&*window, isVisible];
            let on_space: Bool = msg_send![&*window, isOnActiveSpace];
            if !visible.as_bool() || !on_space.as_bool() {
                log::info!(
                    "overlay sight: visible {}, on the active Space {}; brought to the front",
                    visible.as_bool(),
                    on_space.as_bool()
                );
                let () = msg_send![&*window, orderFrontRegardless];
            }
        }
    });
}

pub fn round_corners(window: &WebviewWindow, radius: f64) {
    let ns_window = match window.ns_window() {
        Ok(pointer) => pointer as usize,
        Err(_) => return,
    };
    let _ = window.run_on_main_thread(move || {
        let window = ns_window as *mut AnyObject;
        unsafe {
            let view: Option<objc2::rc::Retained<AnyObject>> = msg_send![&*window, contentView];
            let Some(view) = view else { return };
            let () = msg_send![&*view, setWantsLayer: Bool::YES];
            let layer: Option<objc2::rc::Retained<AnyObject>> = msg_send![&*view, layer];
            if let Some(layer) = layer {
                let () = msg_send![&*layer, setCornerRadius: radius];
                let () = msg_send![&*layer, setMasksToBounds: Bool::YES];
            }
        }
    });
}
