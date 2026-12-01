use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{class, msg_send};
use objc2_foundation::NSString;

const OK: isize = 1;

pub fn pick_file_or_folder() -> Option<String> {
    autoreleasepool(|_| {
        let class: &AnyClass = class!(NSOpenPanel);
        unsafe {
            let panel: Retained<AnyObject> = msg_send![class, openPanel];
            let () = msg_send![&*panel, setCanChooseFiles: Bool::YES];
            let () = msg_send![&*panel, setCanChooseDirectories: Bool::YES];
            let () = msg_send![&*panel, setAllowsMultipleSelection: Bool::NO];
            let () = msg_send![&*panel, setResolvesAliases: Bool::YES];
            let response: isize = msg_send![&*panel, runModal];
            if response != OK {
                return None;
            }
            let url: Option<Retained<AnyObject>> = msg_send![&*panel, URL];
            let path: Option<Retained<NSString>> = msg_send![&*url?, path];
            path.map(|path| path.to_string())
        }
    })
}
