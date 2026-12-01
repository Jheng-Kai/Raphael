use super::cf;
use super::ffi::*;

#[derive(Debug)]
pub struct Awake(IOPMAssertionID);

impl Awake {
    pub fn take(reason: &str) -> Result<Self, String> {
        let kind = cf::string("PreventUserIdleSystemSleep");
        let name = cf::string(reason);
        let mut id: IOPMAssertionID = 0;
        let status = unsafe {
            IOPMAssertionCreateWithName(
                kind.as_ptr(),
                kIOPMAssertionLevelOn,
                name.as_ptr(),
                &mut id,
            )
        };
        if status == kIOReturnSuccess {
            Ok(Self(id))
        } else {
            Err(format!(
                "macOS refused the power assertion (0x{status:08X})"
            ))
        }
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        unsafe { IOPMAssertionRelease(self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_assertion_is_taken_and_released() {
        let awake = Awake::take("Raphael test").unwrap();
        drop(awake);
    }
}
