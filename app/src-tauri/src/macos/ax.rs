use std::ffi::{CStr, c_char, c_void};

use super::cf::{self, Cf};
use super::ffi::*;

pub const TIMEOUT_S: f32 = 0.8;

#[derive(Clone, Debug)]
pub struct Element(Cf);

impl PartialEq for Element {
    fn eq(&self, other: &Self) -> bool {
        unsafe { CFEqual(self.0.as_ptr(), other.0.as_ptr()) != 0 }
    }
}

impl Element {
    pub fn system_wide() -> Option<Self> {
        unsafe { Cf::owned(AXUIElementCreateSystemWide()) }.map(Self::with_timeout)
    }

    pub fn application(pid: i32) -> Option<Self> {
        unsafe { Cf::owned(AXUIElementCreateApplication(pid)) }.map(Self::with_timeout)
    }

    pub fn from_cf(value: Cf) -> Option<Self> {
        (value.type_id() == unsafe { AXUIElementGetTypeID() }).then(|| Self::with_timeout(value))
    }

    fn with_timeout(value: Cf) -> Self {
        unsafe { AXUIElementSetMessagingTimeout(value.as_ptr(), TIMEOUT_S) };
        Self(value)
    }

    pub fn as_ptr(&self) -> AXUIElementRef {
        self.0.as_ptr()
    }

    pub fn attribute_result(&self, attribute: &str) -> Result<Cf, AXError> {
        let name = cf::string(attribute);
        let mut value: CFTypeRef = std::ptr::null();
        let error =
            unsafe { AXUIElementCopyAttributeValue(self.as_ptr(), name.as_ptr(), &mut value) };
        if error != kAXErrorSuccess {
            return Err(error);
        }
        unsafe { Cf::owned(value) }.ok_or(kAXErrorNoValue)
    }

    pub fn attribute(&self, attribute: &str) -> Option<Cf> {
        self.attribute_result(attribute).ok()
    }

    pub fn string(&self, attribute: &str) -> Option<String> {
        self.attribute(attribute)?.string()
    }

    pub fn boolean(&self, attribute: &str) -> Option<bool> {
        self.attribute(attribute)?.boolean()
    }

    pub fn element(&self, attribute: &str) -> Option<Element> {
        Element::from_cf(self.attribute(attribute)?)
    }

    pub fn elements(&self, attribute: &str) -> Vec<Element> {
        self.attribute(attribute)
            .and_then(|value| value.array())
            .unwrap_or_default()
            .into_iter()
            .filter_map(Element::from_cf)
            .collect()
    }

    pub fn role(&self) -> String {
        self.string("AXRole").unwrap_or_default()
    }

    pub fn subrole(&self) -> String {
        self.string("AXSubrole").unwrap_or_default()
    }

    pub fn pid(&self) -> Option<i32> {
        let mut pid = 0;
        (unsafe { AXUIElementGetPid(self.as_ptr(), &mut pid) } == kAXErrorSuccess).then_some(pid)
    }

    pub fn window_id(&self) -> Option<CGWindowID> {
        let mut id: CGWindowID = 0;
        let error = unsafe { _AXUIElementGetWindow(self.as_ptr(), &mut id) };
        (error == kAXErrorSuccess && id != 0).then_some(id)
    }

    pub fn frame(&self) -> Option<CGRect> {
        let origin: CGPoint = self.ax_value("AXPosition", kAXValueTypeCGPoint)?;
        let size: CGSize = self.ax_value("AXSize", kAXValueTypeCGSize)?;
        Some(CGRect { origin, size })
    }

    fn ax_value<T: Default>(&self, attribute: &str, kind: u32) -> Option<T> {
        let value = self.attribute(attribute)?;
        unsafe {
            if value.type_id() != AXValueGetTypeID() || AXValueGetType(value.as_ptr()) != kind {
                return None;
            }
            let mut out = T::default();
            AXValueGetValue(value.as_ptr(), kind, (&raw mut out).cast::<c_void>()).then_some(out)
        }
    }

    pub fn is_settable(&self, attribute: &str) -> bool {
        let name = cf::string(attribute);
        let mut settable: Boolean = 0;
        let error =
            unsafe { AXUIElementIsAttributeSettable(self.as_ptr(), name.as_ptr(), &mut settable) };
        error == kAXErrorSuccess && settable != 0
    }

    pub fn set(&self, attribute: &str, value: &Cf) -> Result<(), AXError> {
        let name = cf::string(attribute);
        let error =
            unsafe { AXUIElementSetAttributeValue(self.as_ptr(), name.as_ptr(), value.as_ptr()) };
        if error == kAXErrorSuccess {
            Ok(())
        } else {
            Err(error)
        }
    }

    pub fn set_bool(&self, attribute: &str, value: bool) -> Result<(), AXError> {
        let name = cf::string(attribute);
        let error = unsafe {
            AXUIElementSetAttributeValue(
                self.as_ptr(),
                name.as_ptr(),
                if value {
                    kCFBooleanTrue
                } else {
                    kCFBooleanFalse
                },
            )
        };
        if error == kAXErrorSuccess {
            Ok(())
        } else {
            Err(error)
        }
    }

    pub fn put_caret(&self, location: i64) -> Result<(), AXError> {
        let range = CFRange {
            location: location as CFIndex,
            length: 0,
        };
        let value = unsafe {
            Cf::owned(AXValueCreate(
                kAXValueTypeCFRange,
                (&raw const range).cast(),
            ))
        };
        value.map_or(Err(kAXErrorFailure), |value| {
            self.set("AXSelectedTextRange", &value)
        })
    }

    pub fn actions(&self) -> Vec<String> {
        let mut names: CFArrayRef = std::ptr::null();
        if unsafe { AXUIElementCopyActionNames(self.as_ptr(), &mut names) } != kAXErrorSuccess {
            return Vec::new();
        }
        unsafe { Cf::owned(names) }
            .and_then(|names| names.array())
            .unwrap_or_default()
            .iter()
            .filter_map(Cf::string)
            .collect()
    }

    pub fn perform(&self, action: &str) -> Result<(), AXError> {
        let name = cf::string(action);
        let error = unsafe { AXUIElementPerformAction(self.as_ptr(), name.as_ptr()) };
        if error == kAXErrorSuccess {
            Ok(())
        } else {
            Err(error)
        }
    }

    pub fn text(&self) -> Option<String> {
        self.attribute("AXValue")?.string()
    }

    pub fn is_secure(&self) -> bool {
        self.subrole() == "AXSecureTextField" || self.role() == "AXSecureTextField"
    }

    pub fn window(&self) -> Option<Element> {
        if self.role() == "AXWindow" {
            return Some(self.clone());
        }
        self.element("AXWindow")
    }
}

unsafe extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

const EVERY_IMAGE: *mut c_void = std::ptr::without_provenance_mut(usize::MAX - 1);

fn constant(name: &CStr) -> Option<CFTypeRef> {
    let found = unsafe { dlsym(EVERY_IMAGE, name.as_ptr()) }.cast::<CFTypeRef>();
    (!found.is_null())
        .then(|| unsafe { *found })
        .filter(|value| !value.is_null())
}

pub fn every_app() -> Option<(CFStringRef, CFTypeRef)> {
    Some((
        constant(c"kAXTrustedCheckOptionTargetBundleIdentifier")?,
        constant(c"kAXTrustedCheckTargetAllApplications")?,
    ))
}

pub fn trusted(prompt: bool) -> bool {
    let prompt = prompt.then_some(unsafe { (kAXTrustedCheckOptionPrompt, kCFBooleanTrue) });
    let options: Vec<_> = prompt.into_iter().chain(every_app()).collect();
    if options.is_empty() {
        return unsafe { AXIsProcessTrusted() };
    }
    cf::dict(&options)
        .is_some_and(|options| unsafe { AXIsProcessTrustedWithOptions(options.as_ptr()) })
}

pub fn focused_window(pid: i32) -> Option<Element> {
    let app = Element::application(pid)?;
    app.element("AXFocusedWindow")
        .or_else(|| app.element("AXMainWindow"))
}
