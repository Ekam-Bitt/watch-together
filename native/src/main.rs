#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Watch Together 2: the system's own web view for controls and calls, mpv for the movie, in one window.
mod mpv;
#[cfg(windows)]
mod video_windows;

use mpv::Player;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

const VIDEO: &[&str] = &["mkv", "mp4", "m4v", "mov", "avi", "webm", "wmv", "flv", "ts", "m2ts", "mpg", "mpeg", "ogv"];
const SUBTITLES: &[&str] = &["srt", "ass", "ssa", "vtt", "sup", "sub"];
const AUDIO: &[&str] = &["mka", "m4a", "mp3", "aac", "ac3", "eac3", "dts", "flac", "ogg", "opus", "wav"];

struct App { player: OnceLock<Player>, picture: OnceLock<usize>, dropped: Mutex<Option<PathBuf>> }
impl App { fn player(&self) -> Result<&Player, String> { self.player.get().ok_or("The movie player couldn't start".into()) } }

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_void;
    extern "C" {
        pub fn wt_video_create(mpv: *mut c_void, webview: *mut c_void) -> *mut c_void;
        pub fn wt_video_place(view: *mut c_void, webview: *mut c_void, x: f64, y: f64, w: f64, h: f64, show: bool);
        pub fn wt_video_destroy(view: *mut c_void);
        pub fn wt_window_buttons(webview: *mut c_void, show: bool);
        pub fn wt_keep_awake(on: bool);
        #[cfg(not(feature = "testing"))]
        pub fn wt_allow(camera: bool, ctx: *mut c_void, done: extern "C" fn(*mut c_void, bool));
        #[cfg(feature = "testing")]
        pub fn wt_pretend_devices(webview: *mut c_void);
        #[cfg(feature = "testing")]
        pub fn wt_photograph(webview: *mut c_void, path: *const std::ffi::c_char);
    }
    #[cfg(not(feature = "testing"))]
    pub extern "C" fn answered(ctx: *mut c_void, ok: bool) {
        let send = unsafe { Box::from_raw(ctx as *mut std::sync::mpsc::Sender<bool>) };
        let _ = send.send(ok);
    }
}

// ---- the movie

async fn pick(app: &AppHandle, title: &str, name: &str, kinds: &[&str]) -> Option<PathBuf> {
    let (send, receive) = std::sync::mpsc::channel();
    let mut dialog = app.dialog().file().set_title(title).add_filter(name, kinds).add_filter("All files", &["*"]);
    if let Some(window) = app.get_webview_window("main") { dialog = dialog.set_parent(&window) }
    dialog.pick_file(move |file| { let _ = send.send(file); });
    tauri::async_runtime::spawn_blocking(move || receive.recv().ok().flatten()).await.ok().flatten()?.into_path().ok()
}
#[tauri::command(async)]
async fn choose(app: AppHandle) -> Result<Option<Value>, String> {
    match pick(&app, "Open your copy of the movie", "Video", VIDEO).await { Some(file) => app.state::<App>().player()?.open(&file).map(Some), None => Ok(None) }
}
#[tauri::command(async)]
async fn choose_track(app: AppHandle, kind: String) -> Result<Option<Value>, String> {
    let (title, name, kinds) = if kind == "audio" { ("Open an audio file for this movie", "Audio", AUDIO) } else { ("Open a subtitle file", "Subtitles", SUBTITLES) };
    match pick(&app, title, name, kinds).await { Some(file) => app.state::<App>().player()?.add(&kind, &file).map(Some), None => Ok(None) }
}
#[tauri::command(async)]
fn open_dropped(app: State<App>) -> Result<Option<Value>, String> {
    let file = app.dropped.lock().unwrap().take();
    file.map(|f| app.player()?.open(&f)).transpose()
}
#[tauri::command]
fn close_movie(app: State<App>) -> Result<(), String> { app.player()?.close(); Ok(()) }
#[tauri::command]
fn order(app: State<App>, serial: u64, seek: Option<f64>, paused: Option<bool>, speed: Option<f64>) -> Result<(), String> { app.player()?.order(serial, seek, paused, speed) }

/// The only player settings the page may touch.
#[tauri::command]
fn tune(app: State<App>, name: String, value: String) -> Result<(), String> {
    const ALLOWED: &[&str] = &["aid", "sid", "audio-delay", "sub-delay", "sub-scale", "sub-pos", "volume"];
    if !ALLOWED.contains(&name.as_str()) { return Err("Unknown setting".into()) }
    app.player()?.mpv.set(&name, &value)
}
#[tauri::command]
fn place(window: WebviewWindow, app: State<App>, x: f64, y: f64, w: f64, h: f64, show: bool) {
    let Some(&_picture) = app.picture.get() else { return };
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(move |page| unsafe { mac::wt_video_place(_picture as _, page.inner(), x, y, w, h, show) });
    #[cfg(windows)]
    let _ = window.run_on_main_thread(move || video_windows::place(x, y, w, h, show));
}

// ---- the window and the computer

#[tauri::command]
fn copy(app: AppHandle, text: String) -> Result<(), String> { app.clipboard().write_text(text).map_err(|e| e.to_string()) }
#[tauri::command]
fn full_screen(window: WebviewWindow, on: Option<bool>) { let now = window.is_fullscreen().unwrap_or(false); let _ = window.set_fullscreen(on.unwrap_or(!now)); }
#[tauri::command]
#[allow(unused_variables)]
fn window_buttons(window: WebviewWindow, on: bool) {
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(move |page| unsafe { mac::wt_window_buttons(page.inner(), on) });
}
/// Only while in a room; in the lobby the screen may sleep as usual.
#[tauri::command]
fn awake(on: bool) {
    #[cfg(target_os = "macos")]
    unsafe { mac::wt_keep_awake(on) };
    #[cfg(windows)]
    video_windows::keep_awake(on);
}
#[tauri::command(async)]
#[allow(unused_variables)]
fn allow(kind: String) -> bool {
    #[cfg(all(target_os = "macos", not(feature = "testing")))]
    {
        let (send, receive) = std::sync::mpsc::channel::<bool>();
        unsafe { mac::wt_allow(kind == "camera", Box::into_raw(Box::new(send)).cast(), mac::answered) };
        receive.recv().unwrap_or(false)
    }
    #[cfg(not(all(target_os = "macos", not(feature = "testing"))))]
    true
}
/// Optional: relay.json in the app's data folder, shared with version 1, a list like
/// [{"urls": "turn:relay.example.com:3478", "username": "…", "credential": "…"}]
#[tauri::command]
fn relays(app: AppHandle) -> Value {
    app.path().data_dir().ok().and_then(|d| std::fs::read_to_string(d.join("Watch Together/relay.json")).ok())
        .and_then(|s| serde_json::from_str::<Value>(s.trim_start_matches('\u{feff}')).ok()).filter(Value::is_array).unwrap_or(json!([]))
}
#[tauri::command(async)]
fn about(app: AppHandle) -> Value {
    let os = os_info::get();
    #[cfg(target_os = "macos")]
    let cpu = std::process::Command::new("/usr/sbin/sysctl").args(["-n", "machdep.cpu.brand_string"]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    #[cfg(not(target_os = "macos"))]
    let cpu = std::env::var("PROCESSOR_IDENTIFIER").unwrap_or_default();
    let platform = if cfg!(target_os = "macos") { "darwin" } else { "win32" };
    json!({ "app": app.package_info().version.to_string(), "system": format!("{} {} {}", os.os_type(), os.version(), std::env::consts::ARCH), "cpu": cpu, "platform": platform,
        "player": app.state::<App>().player().ok().and_then(|p| p.mpv.get("mpv-version")) })
}

#[cfg(feature = "testing")]
#[tauri::command(async)]
fn test_open(app: State<App>, path: String) -> Result<Value, String> { app.player()?.open(&PathBuf::from(path)) }
#[cfg(feature = "testing")]
#[tauri::command]
fn test_get(app: State<App>, name: String) -> Option<String> { app.player().ok()?.mpv.get(&name) }
#[cfg(feature = "testing")]
#[tauri::command]
#[allow(unused_variables)]
fn test_photo(window: WebviewWindow, path: String) {
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(move |page| unsafe { let p = std::ffi::CString::new(path).unwrap(); mac::wt_photograph(page.inner(), p.as_ptr()) });
}
#[cfg(feature = "testing")]
#[tauri::command]
fn test_quit(app: AppHandle) { say_goodbye(&app) }
#[cfg(feature = "testing")]
#[tauri::command]
fn test_log(line: String, done: Option<bool>) { println!("{line}"); if done == Some(true) { std::process::exit(0) } }

#[cfg(target_os = "macos")]
fn menus(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::*;
    let item = |label: &str, id: &str, keys: &str| MenuItem::with_id(app, id, label, true, (!keys.is_empty()).then_some(keys));
    let line = || PredefinedMenuItem::separator(app);
    let about = AboutMetadata { copyright: Some("Open source, MIT License. Plays movies with mpv and FFmpeg. Calls use PeerJS.".into()), ..Default::default() };
    Menu::with_items(app, &[
        &Submenu::with_items(app, "Watch Together 2", true, &[&PredefinedMenuItem::about(app, None, Some(about))?, &line()?, &PredefinedMenuItem::hide(app, None)?, &PredefinedMenuItem::hide_others(app, None)?, &line()?, &item("Quit Watch Together 2", "quit", "CmdOrCtrl+Q")?])?,
        &Submenu::with_items(app, "File", true, &[&item("Open Movie…", "open", "CmdOrCtrl+O")?, &item("Close Movie", "close", "Shift+CmdOrCtrl+W")?, &line()?, &PredefinedMenuItem::close_window(app, None)?])?,
        &Submenu::with_items(app, "Edit", true, &[&PredefinedMenuItem::undo(app, None)?, &PredefinedMenuItem::redo(app, None)?, &line()?, &PredefinedMenuItem::cut(app, None)?, &PredefinedMenuItem::copy(app, None)?, &PredefinedMenuItem::paste(app, None)?, &PredefinedMenuItem::select_all(app, None)?])?,
        &Submenu::with_items(app, "Playback", true, &[&item("Play or Pause", "play", "CmdOrCtrl+P")?, &item("Back 10 Seconds", "back", "CmdOrCtrl+Left")?, &item("Forward 10 Seconds", "forward", "CmdOrCtrl+Right")?, &line()?, &item("Playback Settings…", "settings", "CmdOrCtrl+,")?])?,
        &Submenu::with_items(app, "Room", true, &[&item("Copy Room Code", "code", "Shift+CmdOrCtrl+C")?, &line()?, &item("Microphone On or Off", "mic", "CmdOrCtrl+D")?, &item("Camera On or Off", "cam", "CmdOrCtrl+E")?, &line()?, &item("Leave Room", "leave", "")?])?,
        &Submenu::with_items(app, "View", true, &[&item("Show or Hide Controls", "collapse", "Shift+CmdOrCtrl+H")?, &item("Show or Hide Faces", "people", "Shift+CmdOrCtrl+F")?, &item("Show or Hide Chat", "chat", "Shift+CmdOrCtrl+M")?, &line()?, &PredefinedMenuItem::fullscreen(app, None)?])?,
        &Submenu::with_items(app, "Window", true, &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, None)?])?,
        &Submenu::with_items(app, "Help", true, &[&item("Copy Test Report", "report", "Shift+CmdOrCtrl+R")?])?,
    ])
}

/// The page gets a moment to tell the room it is leaving, or friends would wait a minute or more for someone who has quit.
fn say_goodbye(app: &AppHandle) {
    let _ = app.emit("closing", ());
    if let Some(window) = app.get_webview_window("main") { let _ = window.hide(); }
    let app = app.clone();
    std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_millis(400)); app.exit(0) });
}

fn start(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default()).title("Watch Together 2").inner_size(1180.0, 760.0).min_inner_size(640.0, 420.0)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)     // the room keeps running while other windows cover this one
        .accept_first_mouse(true).on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"));
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    // Edge's engine cancels only its own sound from the microphone unless told to listen to the whole computer; the movie now plays outside it.
    // Without a drawing surface of its own, the window can't keep white patches where a file picker has been.
    #[cfg(windows)]
    let builder = builder.transparent(true).no_redirection_bitmap(true).additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-features=SystemLoopbackAsAecReference --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows");
    #[cfg(feature = "testing")]
    let builder = match std::env::var("WT_TEST") { Ok(file) => builder.initialization_script(&std::fs::read_to_string(file)?), _ => builder };
    let window = builder.build()?;
    let state = app.state::<App>();

    #[cfg(target_os = "macos")]
    {
        #[allow(unused_mut)]
        let mut options = vec![("vo", "libmpv")];
        #[cfg(feature = "testing")]
        let extra = std::env::var("WT_OPTIONS").unwrap_or_default();
        #[cfg(feature = "testing")]
        options.extend(extra.split(' ').filter_map(|o| o.split_once('=')));
        let player = Player::new(&options)?;
        let handle = player.mpv.0 as usize;
        let (send, receive) = std::sync::mpsc::channel();
        window.with_webview(move |page| unsafe {
            #[cfg(feature = "testing")]
            if std::env::var("WT_PRETEND").is_ok() { mac::wt_pretend_devices(page.inner()) }
            let _ = send.send(mac::wt_video_create(handle as _, page.inner()) as usize);
        })?;
        let picture = receive.recv()?;
        if picture == 0 { return Err("The movie picture couldn't start".into()) }
        let _ = (state.picture.set(picture), state.player.set(player));
        app.set_menu(menus(app.handle())?)?;
        app.on_menu_event(|app, event| if event.id().as_ref() == "quit" { say_goodbye(app) } else { let _ = app.emit("menu", event.id().as_ref()); });
    }
    #[cfg(windows)]
    {
        let picture = video_windows::create(window.hwnd()?.0 as isize).ok_or("The movie picture couldn't start")?;
        let player = Player::new(&[("wid", &picture.to_string()), ("vo", "gpu-next,gpu"), ("gpu-context", "d3d11"), ("force-window", "no"), ("input-cursor", "no"), ("cursor-autohide", "no")])?;
        let _ = (state.picture.set(picture as usize), state.player.set(player));
    }

    let (tell, fail, complain) = (app.handle().clone(), app.handle().clone(), app.handle().clone());
    state.player()?.watch(move |status| { let _ = tell.emit("player", status); }, move |why| { let _ = fail.emit("player-failed", why); }, move |line| { let _ = complain.emit("player-note", line); });
    let handle = app.handle().clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event { api.prevent_close(); say_goodbye(&handle) }
        if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
            *handle.state::<App>().dropped.lock().unwrap() = paths.first().cloned();
            let _ = handle.emit("dropped", ());
        }
    });
    Ok(())
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(not(feature = "testing"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        if let Some(w) = app.get_webview_window("main") { let _ = w.unminimize(); let _ = w.set_focus(); }
    }));
    builder.plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_clipboard_manager::init())
        .manage(App { player: OnceLock::new(), picture: OnceLock::new(), dropped: Mutex::new(None) })
        .invoke_handler(tauri::generate_handler![choose, choose_track, open_dropped, close_movie, order, tune, place, copy, full_screen, window_buttons, awake, allow, relays, about,
            #[cfg(feature = "testing")] test_open, #[cfg(feature = "testing")] test_get, #[cfg(feature = "testing")] test_photo, #[cfg(feature = "testing")] test_quit, #[cfg(feature = "testing")] test_log])
        .setup(start)
        .build(tauri::generate_context!()).expect("Watch Together couldn't start")
        .run(|app, event| if let tauri::RunEvent::Exit = event {
            #[cfg(target_os = "macos")]
            if let Some(&p) = app.state::<App>().picture.get() { unsafe { mac::wt_video_destroy(p as _) } }
            let _ = app;
        });
}
