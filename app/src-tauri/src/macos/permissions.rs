use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::autoreleasepool;
use objc2::runtime::{AnyClass, Bool};
use objc2::{class, msg_send};
use objc2_foundation::NSString;

use super::ax;
use super::ffi::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Microphone {
    NotDetermined,
    Restricted,
    Denied,
    Authorized,
}

const AUDIO: &str = "soun";

pub fn microphone() -> Microphone {
    autoreleasepool(|_| {
        let class: &AnyClass = class!(AVCaptureDevice);
        let media = NSString::from_str(AUDIO);
        let status: isize = unsafe { msg_send![class, authorizationStatusForMediaType: &*media] };
        match status {
            1 => Microphone::Restricted,
            2 => Microphone::Denied,
            3 => Microphone::Authorized,
            _ => Microphone::NotDetermined,
        }
    })
}

pub fn request_microphone(wait: Duration) -> bool {
    match microphone() {
        Microphone::Authorized => return true,
        Microphone::Denied | Microphone::Restricted => return false,
        Microphone::NotDetermined => {}
    }
    let (send, receive) = mpsc::channel();
    autoreleasepool(|_| {
        let class: &AnyClass = class!(AVCaptureDevice);
        let media = NSString::from_str(AUDIO);
        let block = RcBlock::new(move |granted: Bool| {
            let _ = send.send(granted.as_bool());
        });
        unsafe {
            let () = msg_send![
                class,
                requestAccessForMediaType: &*media,
                completionHandler: &*block
            ];
        }
    });
    receive.recv_timeout(wait).unwrap_or(false)
}

pub fn ask_microphone() {
    if microphone() != Microphone::NotDetermined {
        return;
    }
    autoreleasepool(|_| {
        let class: &AnyClass = class!(AVCaptureDevice);
        let media = NSString::from_str(AUDIO);
        let block = RcBlock::new(|_granted: Bool| {});
        unsafe {
            let () = msg_send![
                class,
                requestAccessForMediaType: &*media,
                completionHandler: &*block
            ];
        }
    });
}

pub fn accessibility(prompt: bool) -> bool {
    ax::trusted(prompt)
}

pub fn input_monitoring(prompt: bool) -> bool {
    unsafe {
        if CGPreflightListenEventAccess() {
            return true;
        }
        prompt && CGRequestListenEventAccess()
    }
}
