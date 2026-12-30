use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};

pub fn watch(_window: &tauri::WebviewWindow) {
    const SCROLL_WHEEL: u64 = 1 << 22;
    let handler = RcBlock::new(|event: *mut AnyObject| -> *mut AnyObject {
        if !event.is_null() {
            let phase: usize = unsafe { msg_send![&*event, phase] };
            if let Some(down) = resting(phase) {
                super::tell(down);
            }
        }
        event
    });
    let monitor: Option<Retained<AnyObject>> = unsafe {
        msg_send![
            class!(NSEvent),
            addLocalMonitorForEventsMatchingMask: SCROLL_WHEEL,
            handler: &*handler
        ]
    };
    match monitor {
        Some(monitor) => std::mem::forget(monitor),
        None => log::warn!("trackpad: no event monitor, a swipe ends by its pause"),
    }
}

fn resting(phase: usize) -> Option<bool> {
    const BEGAN: usize = 1;
    const ENDED: usize = 1 << 3;
    const CANCELLED: usize = 1 << 4;
    const MAY_BEGIN: usize = 1 << 5;
    match phase {
        BEGAN | MAY_BEGIN => Some(true),
        ENDED | CANCELLED => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_a_touch_and_a_lift_are_told_and_the_moves_and_the_inertia_are_not() {
        let told = [32, 1, 4, 2, 4, 8, 0, 16].map(super::resting);
        assert_eq!(
            told,
            [
                Some(true),
                Some(true),
                None,
                None,
                None,
                Some(false),
                None,
                Some(false)
            ]
        );
    }
}
