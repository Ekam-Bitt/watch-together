//! The movie's picture on Windows. Edge's web view hides anything else inside its own window, so the movie lives in
//! a second, black window that always sits directly behind the see-through one and follows it about.
use std::sync::Mutex;
use windows_sys::Win32::{
    Foundation::*, Graphics::{Dwm::*, Gdi::*}, System::{LibraryLoader::GetModuleHandleW, Power::*, Threading::GetCurrentProcessId},
    UI::{Accessibility::{SetWinEventHook, HWINEVENTHOOK}, Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass}, WindowsAndMessaging::*},
};

#[derive(Clone, Copy)]
struct Windows { app: isize, back: isize, movie: isize, place: (i32, i32, i32, i32), show: bool }
static WINDOWS: Mutex<Option<Windows>> = Mutex::new(None);
fn windows() -> Option<Windows> { *WINDOWS.lock().unwrap() }

/// Call on the main thread. Returns the window for mpv to draw in.
pub fn create(app: isize) -> Option<isize> {
    unsafe {
        let class: Vec<u16> = "WatchTogetherPicture\0".encode_utf16().collect();
        let instance = GetModuleHandleW(std::ptr::null());
        let mut kind: WNDCLASSW = std::mem::zeroed();
        kind.lpfnWndProc = Some(DefWindowProcW);
        kind.hInstance = instance;
        kind.hbrBackground = GetStockObject(BLACK_BRUSH) as HBRUSH;
        kind.lpszClassName = class.as_ptr();
        RegisterClassW(&kind);
        let make = |ex, style, parent: HWND| CreateWindowExW(ex, class.as_ptr(), std::ptr::null(), style | WS_DISABLED | WS_CLIPCHILDREN, 0, 0, 16, 16, parent, std::ptr::null_mut(), instance, std::ptr::null());
        let back = make(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, WS_POPUP, std::ptr::null_mut());
        if back.is_null() { return None }
        let movie = make(WS_EX_NOPARENTNOTIFY, WS_CHILD | WS_CLIPSIBLINGS, back);
        if movie.is_null() { return None }
        let no_border: u32 = DWMWA_COLOR_NONE;
        DwmSetWindowAttribute(back, DWMWA_BORDER_COLOR as u32, (&raw const no_border).cast(), 4);
        *WINDOWS.lock().unwrap() = Some(Windows { app, back: back as isize, movie: movie as isize, place: (0, 0, 16, 16), show: false });
        SetWindowSubclass(app as HWND, Some(follow), 1, 0);
        SetWinEventHook(EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED, std::ptr::null_mut(), Some(cloaked), GetCurrentProcessId(), 0, WINEVENT_OUTOFCONTEXT);
        arrange();
        Some(movie as isize)
    }
}

unsafe extern "system" fn follow(window: HWND, message: u32, w: WPARAM, l: LPARAM, _: usize, _: usize) -> LRESULT {
    let result = DefSubclassProc(window, message, w, l);
    match message {
        WM_WINDOWPOSCHANGED | WM_SHOWWINDOW | WM_SIZE | WM_ACTIVATE | WM_DPICHANGED | WM_EXITSIZEMOVE => arrange(),
        WM_NCDESTROY => {
            RemoveWindowSubclass(window, Some(follow), 1);
            let gone = WINDOWS.lock().unwrap().take();
            if let Some(all) = gone { ShowWindow(all.back as HWND, SW_HIDE); }
        }
        _ => {}
    }
    result
}

/// Going to another virtual desktop hides ("cloaks") the app without sending it a message, and would leave the black window behind on every desktop.
unsafe extern "system" fn cloaked(_: HWINEVENTHOOK, event: u32, window: HWND, object: i32, _: i32, _: u32, _: u32) {
    let Some(all) = windows() else { return };
    if window != all.app as HWND || object != OBJID_WINDOW { return }
    if event == EVENT_OBJECT_CLOAKED { ShowWindow(all.back as HWND, SW_HIDE); } else { arrange() }
}

/// Puts the black window exactly behind the app's, and the movie where the page left its hole.
fn arrange() {
    let Some(all) = windows() else { return };
    let (app, back, movie) = (all.app as HWND, all.back as HWND, all.movie as HWND);
    unsafe {
        if IsIconic(app) != 0 || IsWindowVisible(app) == 0 { ShowWindow(back, SW_HIDE); return }
        let mut frame: RECT = std::mem::zeroed();
        if DwmGetWindowAttribute(app, DWMWA_EXTENDED_FRAME_BOUNDS as u32, (&raw mut frame).cast(), size_of::<RECT>() as u32) != 0 { GetWindowRect(app, &mut frame); }
        let mut screen: MONITORINFO = std::mem::zeroed();
        screen.cbSize = size_of::<MONITORINFO>() as u32;
        GetMonitorInfoW(MonitorFromWindow(app, MONITOR_DEFAULTTONEAREST), &mut screen);
        let m = screen.rcMonitor;
        let fills = IsZoomed(app) != 0 || (frame.left <= m.left && frame.top <= m.top && frame.right >= m.right && frame.bottom >= m.bottom);
        let corners: i32 = if fills { DWMWCP_DONOTROUND } else { DWMWCP_ROUND };
        DwmSetWindowAttribute(back, DWMWA_WINDOW_CORNER_PREFERENCE as u32, (&raw const corners).cast(), 4);
        let mut origin = POINT { x: 0, y: 0 };
        ClientToScreen(app, &mut origin);
        // "Insert after the app" means directly underneath it.
        SetWindowPos(back, app, frame.left, frame.top, frame.right - frame.left, frame.bottom - frame.top, SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW);
        let (x, y, w, h) = all.place;
        SetWindowPos(movie, HWND_TOP, origin.x - frame.left + x, origin.y - frame.top + y, w, h, SWP_NOACTIVATE | if all.show { SWP_SHOWWINDOW } else { SWP_HIDEWINDOW });
    }
}

/// In the screen's own pixels, measured from the top left of the page.
pub fn place(x: f64, y: f64, w: f64, h: f64, show: bool) {
    if let Some(all) = WINDOWS.lock().unwrap().as_mut() {
        if show { all.place = (x.round() as i32, y.round() as i32, w.round().max(1.0) as i32, h.round().max(1.0) as i32) }
        all.show = show;
    }
    arrange();
}
/// Always from the main thread: Windows remembers this per thread.
pub fn keep_awake(on: bool) { unsafe { SetThreadExecutionState(if on { ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS }) }; }
