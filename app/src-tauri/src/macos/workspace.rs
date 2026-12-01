use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{class, msg_send};
use objc2_foundation::NSString;

use super::ax;
use super::ffi::*;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct App {
    pub pid: i32,
    pub id: String,
    pub name: String,
}

fn running_application(pid: i32) -> Option<Retained<AnyObject>> {
    let class: &AnyClass = class!(NSRunningApplication);
    unsafe { msg_send![class, runningApplicationWithProcessIdentifier: pid] }
}

fn ns_string(object: Option<Retained<NSString>>) -> Option<String> {
    object
        .map(|text| text.to_string())
        .filter(|text| !text.is_empty())
}

pub fn app(pid: i32) -> Option<App> {
    autoreleasepool(|_| {
        let running = running_application(pid)?;
        let (bundle, name): (Option<Retained<NSString>>, Option<Retained<NSString>>) = unsafe {
            (
                msg_send![&*running, bundleIdentifier],
                msg_send![&*running, localizedName],
            )
        };
        let executable = executable_name(pid);
        let id = ns_string(bundle)
            .map(|bundle| bundle.to_lowercase())
            .or_else(|| executable.clone())?;
        let name = ns_string(name).or(executable).unwrap_or_else(|| id.clone());
        Some(App { pid, id, name })
    })
}

pub fn executable_name(pid: i32) -> Option<String> {
    let mut buffer = vec![0u8; PROC_PIDPATHINFO_MAXSIZE];
    let length = unsafe { proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    if length <= 0 {
        return None;
    }
    buffer.truncate(length as usize);
    let path = String::from_utf8_lossy(&buffer).into_owned();
    path.rsplit('/').next().map(str::to_owned)
}

pub fn frontmost_pid() -> Option<i32> {
    if let Some(pid) = ax::Element::system_wide()
        .and_then(|system| system.element("AXFocusedApplication"))
        .and_then(|app| app.pid())
    {
        return Some(pid);
    }
    autoreleasepool(|_| {
        let class: &AnyClass = class!(NSWorkspace);
        unsafe {
            let workspace: Retained<AnyObject> = msg_send![class, sharedWorkspace];
            let front: Option<Retained<AnyObject>> = msg_send![&*workspace, frontmostApplication];
            front.map(|front| msg_send![&*front, processIdentifier])
        }
    })
}

pub fn activate(pid: i32) -> bool {
    autoreleasepool(|_| {
        let Some(running) = running_application(pid) else {
            return false;
        };
        let options: usize = 0b11;
        unsafe { msg_send![&*running, activateWithOptions: options] }
    })
}

pub fn own_pid() -> i32 {
    std::process::id() as i32
}

pub fn regular_apps() -> Vec<i32> {
    autoreleasepool(|_| {
        let class: &AnyClass = class!(NSWorkspace);
        let mut pids = Vec::new();
        unsafe {
            let workspace: Retained<AnyObject> = msg_send![class, sharedWorkspace];
            let list: Retained<AnyObject> = msg_send![&*workspace, runningApplications];
            let count: usize = msg_send![&*list, count];
            for index in 0..count {
                let running: Retained<AnyObject> = msg_send![&*list, objectAtIndex: index];
                let policy: isize = msg_send![&*running, activationPolicy];
                if policy == 0 {
                    let pid: i32 = msg_send![&*running, processIdentifier];
                    if pid > 0 {
                        pids.push(pid);
                    }
                }
            }
        }
        pids
    })
}
