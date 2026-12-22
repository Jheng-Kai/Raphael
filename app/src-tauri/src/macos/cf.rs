use std::ffi::c_void;
use std::ptr::NonNull;

use super::ffi::*;

#[derive(Debug)]
pub struct Cf(NonNull<c_void>);

unsafe impl Send for Cf {}
unsafe impl Sync for Cf {}

impl Cf {
    pub unsafe fn owned(ptr: CFTypeRef) -> Option<Self> {
        NonNull::new(ptr.cast_mut()).map(Self)
    }

    pub unsafe fn retained(ptr: CFTypeRef) -> Option<Self> {
        if ptr.is_null() {
            return None;
        }
        unsafe { CFRetain(ptr) };
        NonNull::new(ptr.cast_mut()).map(Self)
    }

    pub fn as_ptr(&self) -> CFTypeRef {
        self.0.as_ptr().cast_const()
    }

    pub fn type_id(&self) -> CFTypeID {
        unsafe { CFGetTypeID(self.as_ptr()) }
    }

    pub fn string(&self) -> Option<String> {
        string_of(self.as_ptr())
    }

    pub fn boolean(&self) -> Option<bool> {
        bool_of(self.as_ptr())
    }

    pub fn int(&self) -> Option<i64> {
        int_of(self.as_ptr())
    }

    pub fn array(&self) -> Option<Vec<Cf>> {
        array_of(self.as_ptr())
    }
}

impl Clone for Cf {
    fn clone(&self) -> Self {
        unsafe { CFRetain(self.as_ptr()) };
        Self(self.0)
    }
}

impl Drop for Cf {
    fn drop(&mut self) {
        unsafe { CFRelease(self.as_ptr()) };
    }
}

pub fn string(text: &str) -> Cf {
    unsafe {
        Cf::owned(CFStringCreateWithBytes(
            kCFAllocatorDefault,
            text.as_ptr(),
            text.len() as CFIndex,
            kCFStringEncodingUTF8,
            0,
        ))
    }
    .expect("CFStringCreateWithBytes failed")
}

pub fn string_of(ptr: CFTypeRef) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    unsafe {
        if CFGetTypeID(ptr) != CFStringGetTypeID() {
            return None;
        }
        let length = CFStringGetLength(ptr);
        let range = CFRange {
            location: 0,
            length,
        };
        let mut needed: CFIndex = 0;
        CFStringGetBytes(
            ptr,
            range,
            kCFStringEncodingUTF8,
            b'?',
            0,
            std::ptr::null_mut(),
            0,
            &mut needed,
        );
        let mut buffer = vec![0u8; needed.max(0) as usize];
        let mut used: CFIndex = 0;
        CFStringGetBytes(
            ptr,
            range,
            kCFStringEncodingUTF8,
            b'?',
            0,
            buffer.as_mut_ptr(),
            buffer.len() as CFIndex,
            &mut used,
        );
        buffer.truncate(used.max(0) as usize);
        Some(String::from_utf8_lossy(&buffer).into_owned())
    }
}

pub fn bool_of(ptr: CFTypeRef) -> Option<bool> {
    if ptr.is_null() {
        return None;
    }
    unsafe {
        if CFGetTypeID(ptr) == CFBooleanGetTypeID() {
            return Some(CFBooleanGetValue(ptr) != 0);
        }
    }
    int_of(ptr).map(|value| value != 0)
}

pub fn int_of(ptr: CFTypeRef) -> Option<i64> {
    if ptr.is_null() {
        return None;
    }
    unsafe {
        let type_id = CFGetTypeID(ptr);
        if type_id == CFBooleanGetTypeID() {
            return Some(i64::from(CFBooleanGetValue(ptr) != 0));
        }
        if type_id != CFNumberGetTypeID() {
            return None;
        }
        let mut value: i64 = 0;
        if CFNumberGetValue(ptr, kCFNumberSInt64Type, (&raw mut value).cast()) != 0 {
            return Some(value);
        }
        let mut real: f64 = 0.0;
        (CFNumberGetValue(ptr, kCFNumberDoubleType, (&raw mut real).cast()) != 0)
            .then_some(real as i64)
    }
}

pub fn f64_of(ptr: CFTypeRef) -> Option<f64> {
    if ptr.is_null() {
        return None;
    }
    unsafe {
        if CFGetTypeID(ptr) != CFNumberGetTypeID() {
            return None;
        }
        let mut real: f64 = 0.0;
        (CFNumberGetValue(ptr, kCFNumberDoubleType, (&raw mut real).cast()) != 0).then_some(real)
    }
}

pub fn array_of(ptr: CFTypeRef) -> Option<Vec<Cf>> {
    if ptr.is_null() {
        return None;
    }
    unsafe {
        if CFGetTypeID(ptr) != CFArrayGetTypeID() {
            return None;
        }
        let count = CFArrayGetCount(ptr);
        Some(
            (0..count)
                .filter_map(|index| Cf::retained(CFArrayGetValueAtIndex(ptr, index)))
                .collect(),
        )
    }
}

pub fn dict_get(dict: CFTypeRef, key: CFStringRef) -> CFTypeRef {
    if dict.is_null() || key.is_null() {
        return std::ptr::null();
    }
    unsafe {
        if CFGetTypeID(dict) != CFDictionaryGetTypeID() {
            return std::ptr::null();
        }
        CFDictionaryGetValue(dict, key)
    }
}

pub fn dict(pairs: &[(CFStringRef, CFTypeRef)]) -> Option<Cf> {
    let (keys, values): (Vec<_>, Vec<_>) = pairs.iter().copied().unzip();
    unsafe {
        Cf::owned(CFDictionaryCreate(
            kCFAllocatorDefault,
            keys.as_ptr(),
            values.as_ptr(),
            pairs.len() as CFIndex,
            (&raw const kCFTypeDictionaryKeyCallBacks).cast(),
            (&raw const kCFTypeDictionaryValueCallBacks).cast(),
        ))
    }
}

#[cfg(test)]
pub fn number(value: i64) -> Cf {
    unsafe {
        Cf::owned(CFNumberCreate(
            kCFAllocatorDefault,
            kCFNumberSInt64Type,
            (&raw const value).cast(),
        ))
    }
    .expect("CFNumberCreate failed")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strings_go_there_and_back_with_any_characters() {
        for text in ["", "Raphael", "拉斐爾 ok ✓", "line\nbreak"] {
            assert_eq!(string(text).string().as_deref(), Some(text));
        }
    }

    #[test]
    fn numbers_and_booleans_read_back() {
        assert_eq!(number(42).int(), Some(42));
        assert_eq!(number(-7).boolean(), Some(true));
        assert_eq!(number(0).boolean(), Some(false));
        assert_eq!(string("1").int(), None);
    }
}
