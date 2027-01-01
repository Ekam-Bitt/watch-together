//! The movie player: a thin layer over libmpv that reports where it is and does as it's told.
use serde::Serialize;
use serde_json::{json, Value};
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[repr(C)]
struct Event { id: c_int, error: c_int, reply: u64, data: *mut c_void }
#[repr(C)]
struct EndFile { reason: c_int, error: c_int }
#[repr(C)]
struct LogLine { prefix: *const c_char, level: *const c_char, text: *const c_char }

#[cfg_attr(target_os = "macos", link(name = "mpv"))]
#[cfg_attr(windows, link(name = "libmpv-2", kind = "raw-dylib"))]
extern "C" {
    fn mpv_create() -> *mut c_void;
    fn mpv_initialize(h: *mut c_void) -> c_int;
    fn mpv_terminate_destroy(h: *mut c_void);
    fn mpv_set_option_string(h: *mut c_void, name: *const c_char, value: *const c_char) -> c_int;
    fn mpv_set_property_string(h: *mut c_void, name: *const c_char, value: *const c_char) -> c_int;
    fn mpv_get_property_string(h: *mut c_void, name: *const c_char) -> *mut c_char;
    fn mpv_command(h: *mut c_void, args: *const *const c_char) -> c_int;
    fn mpv_wait_event(h: *mut c_void, timeout: f64) -> *mut Event;
    fn mpv_error_string(error: c_int) -> *const c_char;
    fn mpv_request_log_messages(h: *mut c_void, level: *const c_char) -> c_int;
    fn mpv_free(data: *mut c_void);
}
const SHUTDOWN: c_int = 1;
const LOG_MESSAGE: c_int = 2;
const END_FILE: c_int = 7;
const FILE_LOADED: c_int = 8;
const SEEK: c_int = 20;
const PLAYBACK_RESTART: c_int = 21;

fn c(s: &str) -> CString { CString::new(s.replace('\0', "")).unwrap() }

pub struct Mpv(pub *mut c_void);
unsafe impl Send for Mpv {}
unsafe impl Sync for Mpv {}           // libmpv's functions may be called from any thread

impl Mpv {
    fn new(options: &[(&str, &str)]) -> Result<Self, String> {
        let h = unsafe { mpv_create() };
        if h.is_null() { return Err("The movie player couldn't start".into()) }
        let m = Mpv(h);
        // The app decides everything: no settings files, scripts, key presses or downloads of mpv's own.
        for (k, v) in [("config", "no"), ("load-scripts", "no"), ("ytdl", "no"), ("input-default-bindings", "no"), ("osc", "no"), ("osd-level", "0"),
            ("idle", "yes"), ("pause", "yes"), ("sid", "no"), ("access-references", "no"), ("sub-auto", "fuzzy"), ("audio-file-auto", "fuzzy")].iter().chain(options) {
            unsafe { mpv_set_option_string(h, c(k).as_ptr(), c(v).as_ptr()) };     // an option this build lacks is no loss
        }
        m.check(unsafe { mpv_initialize(h) })?;
        Ok(m)
    }
    fn check(&self, code: c_int) -> Result<(), String> {
        if code >= 0 { Ok(()) } else { Err(unsafe { CStr::from_ptr(mpv_error_string(code)) }.to_string_lossy().into()) }
    }
    pub fn set(&self, name: &str, value: &str) -> Result<(), String> { self.check(unsafe { mpv_set_property_string(self.0, c(name).as_ptr(), c(value).as_ptr()) }) }
    pub fn get(&self, name: &str) -> Option<String> {
        unsafe {
            let p = mpv_get_property_string(self.0, c(name).as_ptr());
            if p.is_null() { return None }
            let s = CStr::from_ptr(p).to_string_lossy().into_owned();
            mpv_free(p.cast());
            Some(s)
        }
    }
    fn number(&self, name: &str) -> f64 { self.get(name).and_then(|s| s.parse().ok()).unwrap_or(0.0) }
    fn yes(&self, name: &str) -> bool { self.get(name).as_deref() == Some("yes") }
    pub fn command(&self, args: &[&str]) -> Result<(), String> {
        let owned: Vec<CString> = args.iter().map(|a| c(a)).collect();
        let mut list: Vec<*const c_char> = owned.iter().map(|a| a.as_ptr()).collect();
        list.push(std::ptr::null());
        self.check(unsafe { mpv_command(self.0, list.as_ptr()) })
    }
    fn tracks(&self) -> Vec<Value> { self.get("track-list").and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }
}
impl Drop for Mpv { fn drop(&mut self) { unsafe { mpv_terminate_destroy(self.0) } } }

/// What the page is told, ten times a second and whenever something changes.
#[derive(Serialize, Clone, Default)]
pub struct Status { pub serial: u64, pub loaded: bool, pub paused: bool, pub pos: f64, pub speed: f64, pub moving: bool, pub eof: bool, pub dropped: f64, pub decoder: String, pub output: String, pub aspect: f64 }

#[derive(Default)]
struct State { serial: u64, loading: bool, loaded: bool, seeks: u32, seeking: bool, since: Option<Instant> }

pub struct Player { pub mpv: Arc<Mpv>, state: Arc<Mutex<State>>, opening: Mutex<()> }

const NOT_A_VIDEO: &str = "That file isn't a video this app can read";

impl Player {
    pub fn new(options: &[(&str, &str)]) -> Result<Self, String> {
        let mpv = Mpv::new(&[&[("keep-open", "yes"), ("keep-open-pause", "no"), ("hr-seek", "yes"), ("hwdec", "auto-safe"), ("volume-max", "100"), ("audio-client-name", "Watch Together"),
            ("sub-font-size", "46"), ("sub-border-size", "2.5"), ("sub-margin-y", "28")], options].concat())?;
        Ok(Player { mpv: Arc::new(mpv), state: Default::default(), opening: Mutex::new(()) })
    }

    pub fn watch(&self, tell: impl Fn(Status) + Send + 'static, failed: impl Fn(String) + Send + 'static, complain: impl Fn(String) + Send + 'static) {
        unsafe { mpv_request_log_messages(self.mpv.0, c("warn").as_ptr()) };
        let (mpv, state) = (self.mpv.clone(), self.state.clone());
        std::thread::spawn(move || {
            let mut last = Instant::now();
            loop {
                let (id, data) = unsafe { let e = &*mpv_wait_event(mpv.0, 0.1); (e.id, e.data) };
                // Passed on only after the lock is released: the page may be waiting for that same lock.
                let (mut broke, mut complaint) = (None, None);
                let important = {
                    let mut s = state.lock().unwrap();
                    match id {
                        SHUTDOWN => return,
                        FILE_LOADED => { s.loaded = true; true }
                        END_FILE => {
                            let end = unsafe { &*(data as *const EndFile) };
                            if end.reason == 4 {                                     // it broke, as opposed to being closed or replaced
                                s.loaded = false; s.loading = false;
                                broke = Some(unsafe { CStr::from_ptr(mpv_error_string(end.error)) }.to_string_lossy().into_owned());
                            }
                            true
                        }
                        // Only trouble with the picture goes into the test report; other lines could name the file.
                        LOG_MESSAGE => {
                            let (prefix, text) = unsafe { let l = &*(data as *const LogLine); (CStr::from_ptr(l.prefix).to_string_lossy(), CStr::from_ptr(l.text).to_string_lossy()) };
                            if prefix.starts_with("vo") || prefix.starts_with("libmpv_render") { complaint = Some(format!("{prefix}: {}", text.trim())) }
                            false
                        }
                        SEEK => { s.seeks = s.seeks.saturating_sub(1); s.seeking = true; false }
                        PLAYBACK_RESTART => { s.seeking = false; if s.loaded { s.loading = false } true }     // not loaded: a late word from the movie before
                        _ => false
                    }
                };
                if let Some(why) = broke { failed(why) }
                if let Some(line) = complaint { complain(line) }
                if important || last.elapsed() >= Duration::from_millis(100) {
                    last = Instant::now();
                    tell(Self::status(&mpv, &state));
                }
            }
        });
    }

    fn status(mpv: &Mpv, state: &Mutex<State>) -> Status {
        let mut s = state.lock().unwrap();
        // mpv may join two quick seeks into one, so a count that lingers isn't a seek still to come.
        if s.seeks > 0 && !s.seeking && s.since.is_some_and(|t| t.elapsed() > Duration::from_millis(700)) && !mpv.yes("seeking") { s.seeks = 0 }
        if !s.loaded { return Status { serial: s.serial, paused: true, moving: s.loading, speed: 1.0, ..Default::default() } }
        let (paused, eof) = (mpv.yes("pause"), mpv.yes("eof-reached"));
        Status {
            serial: s.serial, loaded: true, paused, eof,
            pos: mpv.number("time-pos/full").max(mpv.number("time-pos")), speed: mpv.number("speed"),
            moving: s.loading || s.seeks > 0 || s.seeking || mpv.yes("paused-for-cache") || (!paused && !eof && mpv.yes("core-idle")),
            dropped: mpv.number("frame-drop-count") + mpv.number("decoder-frame-drop-count"),
            decoder: mpv.get("hwdec-current").unwrap_or_default(), aspect: mpv.number("video-params/aspect"), output: mpv.get("current-vo").unwrap_or_default()
        }
    }

    /// Looks at the file with a second, silent player first, so a bad file never disturbs the movie that is open.
    pub fn open(&self, path: &Path) -> Result<Value, String> {
        if !path.is_file() { return Err("That is not a file".into()) }
        let _one_at_a_time = self.opening.lock().unwrap();                // or the page could hold one movie's details while another plays
        let file = path.to_string_lossy();
        let look = Mpv::new(&[("vo", "null"), ("ao", "null"), ("hwdec", "no"), ("aid", "no")])?;
        look.command(&["loadfile", &file])?;
        let start = Instant::now();
        loop {
            match unsafe { (*mpv_wait_event(look.0, 0.5)).id } {
                FILE_LOADED => break,
                END_FILE => return Err(NOT_A_VIDEO.into()),
                _ if start.elapsed() > Duration::from_secs(20) => return Err(NOT_A_VIDEO.into()),
                _ => {}
            }
        }
        let info = Self::describe(&look, path).ok_or(NOT_A_VIDEO)?;
        {
            let mut s = self.state.lock().unwrap();
            *s = State { serial: s.serial, loading: true, ..Default::default() };
        }
        // Jumps in recordings (.ts, .mpg) can land late, past the picture we need, so there mpv starts looking earlier.
        let loose = look.get("file-format").is_some_and(|f| f.contains("mpeg"));
        for (k, v) in [("hr-seek-demuxer-offset", if loose { "15" } else { "0" }), ("pause", "yes"), ("speed", "1"), ("sid", "no"), ("aid", "auto"), ("audio-delay", "0"), ("sub-delay", "0")] { self.mpv.set(k, v)? }
        self.mpv.command(&["loadfile", &file])?;
        while !self.state.lock().unwrap().loaded {                       // jumps only work once it is open
            if start.elapsed() > Duration::from_secs(40) || !self.state.lock().unwrap().loading { return Err(NOT_A_VIDEO.into()) }
            std::thread::sleep(Duration::from_millis(5));
        }
        Ok(info)
    }

    /// The page learns the movie's name and tracks, never where it is on this computer.
    fn describe(mpv: &Mpv, path: &Path) -> Option<Value> {
        let tracks = mpv.tracks();
        let duration = mpv.number("duration");
        let video = tracks.iter().find(|t| t["type"] == "video" && t["albumart"] != true && t["image"] != true)?;
        if duration <= 0.0 { return None }
        let of = |kind: &str| tracks.iter().filter(|t| t["type"] == kind).map(|t| json!({
            "id": t["id"], "title": t["title"].as_str().unwrap_or(""), "language": t["lang"].as_str().unwrap_or(""),
            "codec": t["codec"], "channels": t["demux-channel-count"], "chosen": t["default"] == true && t["external"] != true
        })).collect::<Vec<_>>();
        Some(json!({
            "name": path.file_name()?.to_string_lossy(), "duration": duration,
            "video": { "codec": video["codec"], "width": video["demux-w"], "height": video["demux-h"] },
            "audio": of("audio"), "subtitles": of("sub")
        }))
    }

    pub fn add(&self, kind: &str, path: &Path) -> Result<Value, String> {
        let count = |k: &str| self.mpv.tracks().iter().filter(|t| t["type"] == k).count();
        let (command, track) = if kind == "audio" { ("audio-add", "audio") } else { ("sub-add", "sub") };
        let before = count(track);
        let result = self.mpv.command(&[command, &path.to_string_lossy(), "select"]);
        if result.is_err() || count(track) == before {
            return Err(if kind == "audio" { "There is no sound in that file" } else { "There are no subtitles in that file" }.into())
        }
        let last = self.mpv.tracks().into_iter().rev().find(|t| t["type"] == track).unwrap_or_default();
        Ok(json!({ "id": last["id"], "title": path.file_name().map(|n| n.to_string_lossy()), "language": "" }))
    }

    pub fn order(&self, serial: u64, seek: Option<f64>, paused: Option<bool>, speed: Option<f64>) -> Result<(), String> {
        {
            let mut s = self.state.lock().unwrap();
            s.serial = serial;
            if seek.is_some() { s.seeks += 1; s.since = Some(Instant::now()) }
        }
        if let Some(v) = speed { self.mpv.set("speed", &format!("{:.4}", v.clamp(0.25, 4.0)))? }
        if paused == Some(true) { self.mpv.set("pause", "yes")? }
        if let Some(at) = seek {
            if self.mpv.command(&["seek", &format!("{:.3}", at.max(0.0)), "absolute+exact"]).is_err() { self.state.lock().unwrap().seeks = 0 }
        }
        if paused == Some(false) { self.mpv.set("pause", "no")? }
        Ok(())
    }

    pub fn close(&self) {
        { let mut s = self.state.lock().unwrap(); *s = State { serial: s.serial, ..Default::default() }; }
        let _ = self.mpv.command(&["stop"]);
    }
}
