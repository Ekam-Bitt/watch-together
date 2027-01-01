//! The movie's picture on Windows: a plain child window that mpv draws into, underneath the see-through page.
use windows_sys::Win32::{Foundation::HWND, System::Power::*, UI::WindowsAndMessaging::*};

pub fn create(parent: isize) -> isize {
    let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
    unsafe {
        CreateWindowExW(WS_EX_NOPARENTNOTIFY, class.as_ptr(), std::ptr::null(), WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | WS_DISABLED,
            0, 0, 16, 16, parent as HWND, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null()) as isize
    }
}
pub fn place(window: isize, x: f64, y: f64, w: f64, h: f64, show: bool) {
    unsafe {
        if !show { ShowWindow(window as HWND, SW_HIDE); return }
        SetWindowPos(window as HWND, HWND_BOTTOM, x.round() as i32, y.round() as i32, w.round() as i32, h.round() as i32, SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }
}
pub fn keep_awake() { unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED) }; }
