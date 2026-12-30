use std::collections::HashMap;
use std::mem::offset_of;
use std::slice::ChunksExactMut;
use std::time::{Duration, Instant};

use windows::Win32::{
    Devices::HumanInterfaceDevice::{
        HIDP_CAPS, HIDP_STATUS_SUCCESS, HidP_GetCaps, HidP_GetUsageValue, HidP_GetUsages,
        HidP_Input, PHIDP_PREPARSED_DATA,
    },
    Foundation::{HANDLE, HWND, LPARAM, LRESULT, POINT, WPARAM},
    UI::{
        Input::{
            GetRawInputData, GetRawInputDeviceInfoW, HRAWINPUT, RAWHID, RAWINPUT, RAWINPUTDEVICE,
            RAWINPUTHEADER, RID_INPUT, RIDEV_INPUTSINK, RIDI_PREPARSEDDATA, RIM_TYPEHID,
            RegisterRawInputDevices,
        },
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GA_ROOT, GetAncestor, GetCursorPos, WM_INPUT, WM_NCDESTROY, WindowFromPoint,
        },
    },
};

const SUBCLASS_ID: usize = 0x5241_5450;
const DIGITIZERS: u16 = 0x0D;
const TOUCHPAD: u16 = 0x05;
const TIP: u16 = 0x42;
const CONTACT_ID: u16 = 0x51;
const CONTACT_COUNT: u16 = 0x54;
const SETTLES: Duration = Duration::from_millis(50);
const REPORTS_AT: usize = offset_of!(RAWINPUT, data) + offset_of!(RAWHID, bRawData);

#[derive(Default)]
struct Touch {
    due: u32,
    touching: u32,
    down: bool,
    left_at: Option<Instant>,
}

impl Touch {
    fn report(
        &mut self,
        contacts: u32,
        tips: impl Iterator<Item = bool>,
        now: Instant,
    ) -> Option<bool> {
        if contacts > 0 {
            self.due = contacts;
            self.touching = 0;
        }
        for tip in tips.take(self.due as usize) {
            self.due -= 1;
            self.touching += u32::from(tip);
        }
        if self.due > 0 {
            return None;
        }
        let down = match self.touching {
            0 => false,
            1 => self.down && now - *self.left_at.get_or_insert(now) < SETTLES,
            _ => true,
        };
        if !(down && self.touching == 1) {
            self.left_at = None;
        }
        (down != std::mem::replace(&mut self.down, down)).then_some(down)
    }
}

struct Pad {
    parsed: Vec<u64>,
    links: u16,
    touch: Touch,
}

impl Pad {
    fn open(device: HANDLE) -> Option<Self> {
        let mut size = 0;
        unsafe { GetRawInputDeviceInfoW(Some(device), RIDI_PREPARSEDDATA, None, &mut size) };
        let mut parsed = vec![0_u64; (size as usize).div_ceil(8)];
        let to = Some(parsed.as_mut_ptr().cast());
        let read =
            unsafe { GetRawInputDeviceInfoW(Some(device), RIDI_PREPARSEDDATA, to, &mut size) };
        if read == 0 || read == u32::MAX {
            return None;
        }
        let mut caps = HIDP_CAPS::default();
        let known = PHIDP_PREPARSED_DATA(parsed.as_ptr() as isize);
        if unsafe { HidP_GetCaps(known, &mut caps) } != HIDP_STATUS_SUCCESS {
            return None;
        }
        log::info!("trackpad: this touchpad tells when fingers rest and lift");
        Some(Self {
            parsed,
            links: caps.NumberLinkCollectionNodes,
            touch: Touch::default(),
        })
    }

    fn report(&mut self, report: &mut [u8]) -> Option<bool> {
        let known = PHIDP_PREPARSED_DATA(self.parsed.as_ptr() as isize);
        let contacts = value(known, 0, CONTACT_COUNT, report).unwrap_or(0);
        let tips = (1..self.links).filter_map(|link| {
            value(known, link, CONTACT_ID, report)?;
            let (mut on, mut count) = ([0_u16; 8], 8);
            let read = unsafe {
                HidP_GetUsages(
                    HidP_Input,
                    DIGITIZERS,
                    Some(link),
                    on.as_mut_ptr(),
                    &mut count,
                    known,
                    report,
                )
            };
            Some(read == HIDP_STATUS_SUCCESS && on[..count as usize].contains(&TIP))
        });
        self.touch.report(contacts, tips, Instant::now())
    }
}

fn value(known: PHIDP_PREPARSED_DATA, link: u16, usage: u16, report: &[u8]) -> Option<u32> {
    let mut value = 0;
    let read = unsafe {
        HidP_GetUsageValue(
            HidP_Input,
            DIGITIZERS,
            Some(link),
            usage,
            &mut value,
            known,
            report,
        )
    };
    (read == HIDP_STATUS_SUCCESS).then_some(value)
}

#[derive(Default)]
struct Watch {
    pads: HashMap<isize, Option<Pad>>,
    told: bool,
}

impl Watch {
    fn heard(&mut self, hwnd: HWND, input: LPARAM) -> Option<bool> {
        let down = self.read(HRAWINPUT(input.0 as _))?;
        if down && !under_pointer(hwnd) {
            return None;
        }
        (down != std::mem::replace(&mut self.told, down)).then_some(down)
    }

    fn read(&mut self, input: HRAWINPUT) -> Option<bool> {
        let header = size_of::<RAWINPUTHEADER>() as u32;
        let mut size = 0;
        unsafe { GetRawInputData(input, RID_INPUT, None, &mut size, header) };
        let mut message = vec![0_u64; (size as usize).div_ceil(8)];
        let to = Some(message.as_mut_ptr().cast());
        if unsafe { GetRawInputData(input, RID_INPUT, to, &mut size, header) } == u32::MAX {
            return None;
        }
        let (device, reports) = reports(&mut message)?;
        let pad = self
            .pads
            .entry(device.0 as isize)
            .or_insert_with(|| Pad::open(device))
            .as_mut()?;
        reports.filter_map(|report| pad.report(report)).last()
    }
}

fn reports(message: &mut [u64]) -> Option<(HANDLE, ChunksExactMut<'_, u8>)> {
    if size_of_val(message) < REPORTS_AT {
        return None;
    }
    let raw = message.as_ptr().cast::<RAWINPUT>();
    let (head, each, count) = unsafe {
        let hid = &raw const (*raw).data.hid;
        ((*raw).header, (*hid).dwSizeHid, (*hid).dwCount)
    };
    if head.dwType != RIM_TYPEHID.0 || each == 0 {
        return None;
    }
    let bytes = unsafe { message.align_to_mut::<u8>() }.1;
    let whole = bytes[REPORTS_AT..].get_mut(..each as usize * count as usize)?;
    Some((head.hDevice, whole.chunks_exact_mut(each as usize)))
}

fn under_pointer(hwnd: HWND) -> bool {
    let mut at = POINT::default();
    unsafe { GetCursorPos(&mut at).is_ok() && GetAncestor(WindowFromPoint(at), GA_ROOT) == hwnd }
}

pub(super) fn watch(window: &tauri::WebviewWindow) {
    if let Err(error) = window.hwnd().map_err(|e| e.to_string()).and_then(attach) {
        log::warn!("trackpad: no finger reports, a swipe ends by its pause: {error}");
    }
}

fn attach(hwnd: HWND) -> Result<(), String> {
    let watch = Box::into_raw(Box::<Watch>::default());
    if !unsafe { SetWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID, watch as usize) }.as_bool()
    {
        drop(unsafe { Box::from_raw(watch) });
        return Err("the window cannot be listened to".into());
    }
    let device = RAWINPUTDEVICE {
        usUsagePage: DIGITIZERS,
        usUsage: TOUCHPAD,
        dwFlags: RIDEV_INPUTSINK,
        hwndTarget: hwnd,
    };
    unsafe { RegisterRawInputDevices(&[device], size_of::<RAWINPUTDEVICE>() as u32) }
        .map_err(|e| e.to_string())
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    let watch = data as *mut Watch;
    if message == WM_NCDESTROY {
        unsafe {
            let _ = RemoveWindowSubclass(hwnd, Some(window_proc), id);
            drop(Box::from_raw(watch));
        }
    } else if message == WM_INPUT
        && let Some(down) = unsafe { &mut *watch }.heard(hwnd, lparam)
    {
        super::tell(down);
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_report_of_one_finger_is_read_however_short_it_is() {
        let bytes = [0x0807_0605_0403_0201, 0x0C0B_0A09];
        let mut one = [2 | 44 << 32, 7, 0, 12 | 1 << 32, bytes[0], bytes[1]];
        let (device, found) = super::reports(&mut one).unwrap();
        assert_eq!(device.0 as usize, 7);
        assert_eq!(found.collect::<Vec<_>>(), [(1..=12).collect::<Vec<u8>>()]);

        let mut cut = [2 | 44 << 32, 7, 0, 12 | 2 << 32, bytes[0], bytes[1]];
        assert!(super::reports(&mut cut).is_none());
    }

    fn told(reports: &[(u64, u32, &[bool])]) -> Vec<(u64, bool)> {
        let (start, mut touch) = (Instant::now(), Touch::default());
        reports
            .iter()
            .filter_map(|&(at, contacts, tips)| {
                let now = start + Duration::from_millis(at);
                let down = touch.report(contacts, tips.iter().copied(), now)?;
                Some((at, down))
            })
            .collect()
    }

    #[test]
    fn two_resting_fingers_are_told_once_and_their_lift_at_once() {
        let whole = told(&[
            (0, 1, &[true, false]),
            (8, 2, &[true, true]),
            (16, 2, &[true, true]),
            (5000, 2, &[true, true]),
            (5008, 2, &[false, false]),
            (5016, 1, &[true, false]),
            (5024, 1, &[false, false]),
        ]);
        assert_eq!(whole, [(8, true), (5008, false)]);
    }

    #[test]
    fn a_frame_sent_a_finger_at_a_time_counts_once_it_is_whole() {
        let split = told(&[
            (0, 2, &[true]),
            (2, 0, &[true]),
            (8, 2, &[true]),
            (10, 0, &[false]),
            (16, 1, &[false]),
        ]);
        assert_eq!(split, [(2, true), (16, false)]);
    }

    #[test]
    fn a_lift_a_finger_at_a_time_leaves_nothing_for_the_next_touch() {
        let again = told(&[
            (0, 2, &[true, true]),
            (8, 2, &[true, false]),
            (16, 1, &[false, false]),
            (900, 2, &[true, true]),
            (1000, 2, &[true, false]),
            (1008, 2, &[true, true]),
        ]);
        assert_eq!(again, [(0, true), (16, false), (900, true)]);
    }

    #[test]
    fn a_finger_gone_for_one_frame_is_no_lift_and_one_left_behind_is() {
        let blink = told(&[
            (0, 2, &[true, true]),
            (8, 2, &[true, false]),
            (16, 2, &[true, true]),
            (100, 2, &[true, false]),
            (108, 1, &[true, false]),
            (150, 1, &[true, false]),
            (158, 1, &[true, false]),
            (166, 2, &[true, true]),
        ]);
        assert_eq!(blink, [(0, true), (150, false), (166, true)]);
    }
}
