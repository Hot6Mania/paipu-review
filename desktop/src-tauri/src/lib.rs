mod engines;
mod mikiri_ffi;
mod proxy;
mod updater;
mod window_state;

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, PhysicalSize, Size, State, WindowEvent};

use crate::engines::{
    delete_model_file, has_verified_model, run_native_miai_review, run_native_miai_whatif,
    run_native_rust_review, run_native_rust_whatif, write_model_chunk, EngineCache,
};
use crate::mikiri_ffi::active_isa;
use crate::proxy::{
    download_official_model_bytes, native_http_fetch, open_external_url, NativeHttpResponse,
};
use crate::updater::{
    check_latest_desktop_release, download_and_install_desktop_update, DesktopUpdateInfo,
};

#[derive(Default)]
struct AuthState {
    pending_payload: Mutex<Option<String>>,
}

#[derive(Default)]
struct FileOpenState {
    pending_file: Mutex<Option<(String, String)>>,
}

/// Lock-free storage for the active aspect ratio (`f64::to_bits`, `0` = unlocked),
/// read directly inside the Win32 `WM_SIZING` subclass procedure (Windows) or resize handler (macOS/Linux).
static LOCKED_ASPECT_RATIO_BITS: AtomicU64 = AtomicU64::new(0);
#[cfg(not(target_os = "windows"))]
static ASPECT_RESIZE_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
static MAIN_WINDOW_WAS_MINIMIZED: AtomicBool = AtomicBool::new(false);
static MAIN_WINDOW_LAST_FULLSCREEN: AtomicBool = AtomicBool::new(false);

fn emit_fullscreen_state(app: &AppHandle, enabled: bool) {
    let prev = MAIN_WINDOW_LAST_FULLSCREEN.swap(enabled, Ordering::AcqRel);
    if prev != enabled {
        let _ = app.emit_to("main", "paipu-native-fullscreen", enabled);
    }
}

fn emit_native_focus(app: &AppHandle) {
    static START: OnceLock<Instant> = OnceLock::new();
    static LAST_MS: AtomicU64 = AtomicU64::new(0);
    let now_ms = START.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1;
    let prev = LAST_MS.load(Ordering::Acquire);
    if prev != 0 && now_ms.saturating_sub(prev) < 120 {
        return;
    }
    if LAST_MS
        .compare_exchange(prev, now_ms, Ordering::AcqRel, Ordering::Relaxed)
        .is_ok()
    {
        let _ = app.emit_to("main", "paipu-native-focus", ());
    }
}

#[allow(dead_code)]
fn decode_utf16_clipboard_slice(slice: &[u16], max_chars: usize) -> Option<String> {
    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    if end > max_chars {
        return None;
    }
    Some(String::from_utf16_lossy(&slice[..end]))
}

#[allow(dead_code)]
#[repr(C)]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct WinRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[allow(dead_code)]
const WMSZ_LEFT: usize = 1;
#[allow(dead_code)]
const WMSZ_RIGHT: usize = 2;
#[allow(dead_code)]
const WMSZ_TOP: usize = 3;
#[allow(dead_code)]
const WMSZ_TOPLEFT: usize = 4;
#[allow(dead_code)]
const WMSZ_TOPRIGHT: usize = 5;
#[allow(dead_code)]
const WMSZ_BOTTOM: usize = 6;
#[allow(dead_code)]
const WMSZ_BOTTOMLEFT: usize = 7;
#[allow(dead_code)]
const WMSZ_BOTTOMRIGHT: usize = 8;

/// Adjusts a proposed outer window `RECT` during `WM_SIZING` so the client area maintains `ratio`
/// while keeping the opposite edge/corner anchored. Runs before Windows paints each frame,
/// completely eliminating post-resize jitter.
#[allow(dead_code)]
fn constrain_sizing_rect(
    rect: &mut WinRect,
    edge: usize,
    chrome_w: i32,
    chrome_h: i32,
    min_client_w: i32,
    min_client_h: i32,
    ratio: f64,
) -> bool {
    if !ratio.is_finite() || !(0.5..=4.0).contains(&ratio) {
        return false;
    }
    let min_h = (min_client_h.max(360) as f64).max(min_client_w.max(640) as f64 / ratio);
    let min_w = min_h * ratio;
    let max_h = 4320.0_f64.min(7680.0 / ratio);
    let max_w = max_h * ratio;

    let cw = ((rect.right - rect.left) - chrome_w).max(1) as f64;
    let ch = ((rect.bottom - rect.top) - chrome_h).max(1) as f64;

    let (tw, th) = match edge {
        WMSZ_LEFT | WMSZ_RIGHT => {
            let w = cw.clamp(min_w, max_w);
            (w.round() as i32, (w / ratio).round() as i32)
        }
        WMSZ_TOP | WMSZ_BOTTOM => {
            let h = ch.clamp(min_h, max_h);
            ((h * ratio).round() as i32, h.round() as i32)
        }
        WMSZ_TOPLEFT | WMSZ_TOPRIGHT | WMSZ_BOTTOMLEFT | WMSZ_BOTTOMRIGHT => {
            // Orthogonal projection onto the aspect line (w = ratio * h) avoids abrupt axis flips.
            let h = ((ratio * cw + ch) / (ratio * ratio + 1.0)).clamp(min_h, max_h);
            ((h * ratio).round() as i32, h.round() as i32)
        }
        _ => return false,
    };

    let outer_w = tw + chrome_w;
    let outer_h = th + chrome_h;

    match edge {
        WMSZ_LEFT => {
            rect.left = rect.right - outer_w;
            rect.bottom = rect.top + outer_h;
        }
        WMSZ_RIGHT => {
            rect.right = rect.left + outer_w;
            rect.bottom = rect.top + outer_h;
        }
        WMSZ_TOP => {
            rect.top = rect.bottom - outer_h;
            rect.right = rect.left + outer_w;
        }
        WMSZ_BOTTOM => {
            rect.bottom = rect.top + outer_h;
            rect.right = rect.left + outer_w;
        }
        WMSZ_TOPLEFT => {
            rect.left = rect.right - outer_w;
            rect.top = rect.bottom - outer_h;
        }
        WMSZ_TOPRIGHT => {
            rect.right = rect.left + outer_w;
            rect.top = rect.bottom - outer_h;
        }
        WMSZ_BOTTOMLEFT => {
            rect.left = rect.right - outer_w;
            rect.bottom = rect.top + outer_h;
        }
        WMSZ_BOTTOMRIGHT => {
            rect.right = rect.left + outer_w;
            rect.bottom = rect.top + outer_h;
        }
        _ => return false,
    }
    true
}

#[cfg(target_os = "windows")]
mod win_aspect {
    use super::{constrain_sizing_rect, emit_native_focus, WinRect, LOCKED_ASPECT_RATIO_BITS};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::OnceLock;

    const WM_SIZE: u32 = 0x0005;
    const WM_ACTIVATE: u32 = 0x0006;
    const WM_SIZING: u32 = 0x0214;
    const SIZE_RESTORED: usize = 0;
    const SIZE_MINIMIZED: usize = 1;
    const SIZE_MAXIMIZED: usize = 2;
    const WA_INACTIVE: usize = 0;
    const SUBCLASS_ID: usize = 0x5052_4153; // "PRAS"

    static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();
    static SUBCLASS_WAS_MINIMIZED: AtomicBool = AtomicBool::new(false);

    type SubclassProc = unsafe extern "system" fn(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
        uid_subclass: usize,
        dw_ref_data: usize,
    ) -> isize;

    #[link(name = "comctl32")]
    extern "system" {
        fn SetWindowSubclass(
            hwnd: *mut c_void,
            pfn_subclass: SubclassProc,
            uid_subclass: usize,
            dw_ref_data: usize,
        ) -> i32;
        fn DefSubclassProc(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowRect(hwnd: *mut c_void, lp_rect: *mut WinRect) -> i32;
        fn GetClientRect(hwnd: *mut c_void, lp_rect: *mut WinRect) -> i32;
        fn GetDpiForWindow(hwnd: *mut c_void) -> u32;
    }

    fn schedule_native_focus() {
        if let Some(app) = APP_HANDLE.get() {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                emit_native_focus(&handle);
            });
        }
    }

    unsafe extern "system" fn aspect_subclass_proc(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
        _uid_subclass: usize,
        _dw_ref_data: usize,
    ) -> isize {
        if msg == WM_SIZE {
            if wparam == SIZE_MINIMIZED {
                SUBCLASS_WAS_MINIMIZED.store(true, Ordering::Release);
            } else if (wparam == SIZE_RESTORED || wparam == SIZE_MAXIMIZED)
                && SUBCLASS_WAS_MINIMIZED.swap(false, Ordering::AcqRel)
            {
                schedule_native_focus();
            }
        } else if msg == WM_ACTIVATE {
            let active_state = wparam & 0xFFFF;
            let is_minimized = ((wparam >> 16) & 0xFFFF) != 0;
            if active_state != WA_INACTIVE && !is_minimized {
                SUBCLASS_WAS_MINIMIZED.store(false, Ordering::Release);
                schedule_native_focus();
            }
        } else if msg == WM_SIZING && lparam != 0 {
            let bits = LOCKED_ASPECT_RATIO_BITS.load(Ordering::Relaxed);
            if bits != 0 {
                let ratio = f64::from_bits(bits);
                let mut win_rc = WinRect::default();
                let mut cli_rc = WinRect::default();
                if GetWindowRect(hwnd, &mut win_rc) != 0 && GetClientRect(hwnd, &mut cli_rc) != 0 {
                    let chrome_w = (win_rc.right - win_rc.left) - (cli_rc.right - cli_rc.left);
                    let chrome_h = (win_rc.bottom - win_rc.top) - (cli_rc.bottom - cli_rc.top);
                    let dpi = GetDpiForWindow(hwnd).max(96) as f64;
                    let scale = dpi / 96.0;
                    // Matches tauri.conf.json minWidth=900, minHeight=640 (logical px)
                    let min_cw = (900.0 * scale).ceil() as i32;
                    let min_ch = (640.0 * scale).ceil() as i32;
                    let rect = &mut *(lparam as *mut WinRect);
                    if constrain_sizing_rect(rect, wparam, chrome_w, chrome_h, min_cw, min_ch, ratio)
                    {
                        return 1; // TRUE: Windows applies the adjusted RECT directly without double-painting
                    }
                }
            }
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    pub fn install(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
        let _ = APP_HANDLE.set(app.clone());
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                let _ = SetWindowSubclass(hwnd.0 as *mut c_void, aspect_subclass_proc, SUBCLASS_ID, 0);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod win_aspect {
    pub fn install(_app: &tauri::AppHandle, _window: &tauri::WebviewWindow) {}
}

#[cfg(target_os = "windows")]
mod win_clipboard {
    use std::ffi::c_void;
    use std::thread;
    use std::time::Duration;

    const CF_UNICODETEXT: u32 = 13;

    #[link(name = "user32")]
    extern "system" {
        fn IsClipboardFormatAvailable(format: u32) -> i32;
        fn OpenClipboard(hwnd_new_owner: *mut c_void) -> i32;
        fn GetClipboardData(u_format: u32) -> *mut c_void;
        fn CloseClipboard() -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(h_mem: *mut c_void) -> i32;
        fn GlobalSize(h_mem: *mut c_void) -> usize;
    }

    struct ClipboardGuard;
    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }

    struct GlobalLockGuard(*mut c_void);
    impl Drop for GlobalLockGuard {
        fn drop(&mut self) {
            unsafe {
                GlobalUnlock(self.0);
            }
        }
    }

    /// Reads CF_UNICODETEXT from the Windows clipboard without requiring WebView2 DOM focus.
    /// Returns `Some(text)` when read (including `""` if no unicode text or over `max_chars`),
    /// or `None` if the clipboard remained locked by another process.
    pub fn read_text(max_chars: usize) -> Option<String> {
        unsafe {
            if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
                return Some(String::new());
            }
            let mut opened = false;
            for attempt in 0..8 {
                if OpenClipboard(std::ptr::null_mut()) != 0 {
                    opened = true;
                    break;
                }
                if attempt < 7 {
                    thread::sleep(Duration::from_millis(15));
                }
            }
            if !opened {
                return None;
            }
            let _clip_guard = ClipboardGuard;

            let handle = GetClipboardData(CF_UNICODETEXT);
            if handle.is_null() {
                return Some(String::new());
            }
            let byte_size = GlobalSize(handle);
            if byte_size < 2 {
                return Some(String::new());
            }
            let ptr = GlobalLock(handle) as *const u16;
            if ptr.is_null() {
                return Some(String::new());
            }
            let _lock_guard = GlobalLockGuard(handle);

            let total_u16 = byte_size / 2;
            let cap_u16 = max_chars.saturating_add(1).min(total_u16);
            let slice = std::slice::from_raw_parts(ptr, cap_u16);
            Some(super::decode_utf16_clipboard_slice(slice, max_chars).unwrap_or_default())
        }
    }
}

#[cfg(target_os = "macos")]
mod win_clipboard {
    use std::process::{Command, Stdio};

    /// Reads UTF-8 plain text from the macOS pasteboard via `pbpaste` without requiring WKWebView focus.
    pub fn read_text(max_chars: usize) -> Option<String> {
        let output = Command::new("/usr/bin/pbpaste")
            .env("LANG", "en_US.UTF-8")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8(output.stdout).ok()?;
        if text.chars().count() > max_chars {
            return Some(String::new());
        }
        Some(text)
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod win_clipboard {
    use std::process::{Command, Stdio};

    fn run_clip_cmd(cmd: &str, args: &[&str], max_chars: usize) -> Option<String> {
        let output = Command::new(cmd)
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8(output.stdout).ok()?;
        if text.chars().count() > max_chars {
            return Some(String::new());
        }
        Some(text)
    }

    /// Reads UTF-8 plain text from Wayland (`wl-paste`) or X11 (`xclip` / `xsel`) clipboards.
    pub fn read_text(max_chars: usize) -> Option<String> {
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            if let Some(txt) =
                run_clip_cmd("wl-paste", &["--no-newline", "--type", "text/plain"], max_chars)
            {
                return Some(txt);
            }
        }
        run_clip_cmd("xclip", &["-o", "-selection", "clipboard"], max_chars)
            .or_else(|| run_clip_cmd("xsel", &["-ob"], max_chars))
    }
}

const MAX_OPEN_FILE_BYTES: u64 = 15 * 1024 * 1024;

fn local_file_path(arg: &str) -> Option<&Path> {
    if arg.is_empty()
        || arg.len() > 4096
        || arg.starts_with('-')
        || arg.contains('"')
        || arg.chars().any(char::is_control)
    {
        return None;
    }
    let path = Path::new(arg);
    if !matches!(
        path.extension()?.to_str()?.to_ascii_lowercase().as_str(),
        "json" | "jsonl"
    ) {
        return None;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        for component in path.components() {
            match component {
                Component::Prefix(p)
                    if !matches!(p.kind(), Prefix::Disk(_)) || !path.is_absolute() =>
                {
                    return None
                }
                Component::Normal(n) if n.to_str()?.contains(':') => return None,
                Component::ParentDir => return None,
                _ => {}
            }
        }
        if path.has_root() && !path.is_absolute() {
            return None;
        }
    }
    #[cfg(unix)]
    {
        use std::path::Component;
        if path
            .components()
            .any(|c| matches!(c, Component::ParentDir))
        {
            return None;
        }
    }
    Some(path)
}

fn extract_paipu_file_payload(arg: &str, cwd: Option<&Path>) -> Option<(String, String)> {
    let input = local_file_path(arg)?;
    // A second instance can have a different working directory from the first.
    let joined;
    let path = if input.is_absolute() {
        input
    } else {
        let base = cwd.filter(|p| p.is_absolute())?;
        joined = base.join(input);
        local_file_path(joined.to_str()?)?
    };
    #[cfg(unix)]
    {
        if std::fs::symlink_metadata(path)
            .map_or(true, |m| m.file_type().is_symlink() || !m.is_file())
        {
            return None;
        }
    }
    let mut opts = std::fs::File::options();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.custom_flags(0x0020_0000).share_mode(1); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = opts.open(path).ok()?;
    let meta = file.metadata().ok()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return None;
        }
    }
    if !meta.is_file() || !(1..=MAX_OPEN_FILE_BYTES).contains(&meta.len()) {
        return None;
    }
    let mut content = String::new();
    let n = file
        .take(MAX_OPEN_FILE_BYTES + 1)
        .read_to_string(&mut content)
        .ok()?;
    if !(1..=MAX_OPEN_FILE_BYTES).contains(&(n as u64)) || content.contains('\0') {
        return None;
    }
    let data = content.trim_start_matches('\u{feff}').trim_start();
    if !data.starts_with(['{', '[']) {
        return None;
    }
    Some((path.file_name()?.to_str()?.to_owned(), content))
}

fn extract_auth_payload(arg: &str) -> Option<String> {
    if arg.len() > 2048
        || arg.contains(['\\', '"'])
        || arg.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let url = url::Url::parse(arg).ok()?;
    if url.scheme() != "paipureview"
        || url.host_str() != Some("auth")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return None;
    }
    let payload = match (url.fragment(), url.query()) {
        (Some(f), None) | (None, Some(f)) => f,
        // Handoff page supplies identical query + fragment (`paipureview://auth?qs#qs`) for broad OS/browser compatibility.
        (Some(f), Some(q)) if f == q => f,
        _ => return None,
    };
    let mut keys = std::collections::HashSet::new();
    let mut outcomes = 0;
    for (key, value) in url::form_urlencoded::parse(payload.as_bytes()) {
        if !keys.insert(key.to_string())
            || value.is_empty()
            || value.len() > 1026
            || value.chars().any(char::is_control)
        {
            return None;
        }
        match key.as_ref() {
            "auth_code"
                if value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._~+/-=".contains(&b)) =>
            {
                outcomes += 1
            }
            "auth_linked" if matches!(value.as_ref(), "discord" | "github") => outcomes += 1,
            "auth_error" => outcomes += 1,
            "auth_provider" if matches!(value.as_ref(), "discord" | "github") => {}
            _ => return None,
        }
    }
    (outcomes == 1).then(|| payload.to_owned())
}

/// Ensures `HKCU\Software\Classes\paipureview` always points to the exact running executable
/// so Discord/GitHub OAuth callbacks (`paipureview://auth#...`) reliably return to the app.
#[cfg(target_os = "windows")]
fn register_windows_url_protocol() {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe_str = exe.to_string_lossy().into_owned();
    let icon_val = format!("{exe_str},0");
    let cmd_val = format!("\"{exe_str}\" \"%1\"");

    let run_reg = |args: &[&str]| {
        let _ = Command::new("reg")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    };
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\paipureview",
        "/ve",
        "/d",
        "URL:paipu-review Protocol",
        "/f",
    ]);
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\paipureview",
        "/v",
        "URL Protocol",
        "/d",
        "",
        "/f",
    ]);
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\paipureview\DefaultIcon",
        "/ve",
        "/d",
        &icon_val,
        "/f",
    ]);
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\paipureview\shell\open\command",
        "/ve",
        "/d",
        &cmd_val,
        "/f",
    ]);
}

#[cfg(all(unix, not(target_os = "macos")))]
fn register_desktop_url_protocol() {
    use std::process::{Command, Stdio};

    let exe_path = std::env::var("APPIMAGE")
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::env::current_exe()
                .ok()
                .and_then(|p| p.into_os_string().into_string().ok())
        });
    let Some(exe) = exe_path else {
        return;
    };
    if exe.is_empty()
        || exe.len() > 2048
        || exe
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '$' | '`' | '\\' | '%'))
    {
        return;
    }
    let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) else {
        return;
    };
    let apps_dir = std::env::var_os("XDG_DATA_HOME")
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| home.join(".local").join("share"))
        .join("applications");
    if std::fs::create_dir_all(&apps_dir).is_err() {
        return;
    }
    let desktop_name = "paipu-review-url-handler.desktop";
    let desktop_path = apps_dir.join(desktop_name);
    let content = format!(
        "[Desktop Entry]\nType=Application\nName=paipu-review\nExec=\"{exe}\" %u\nStartupNotify=false\nNoDisplay=true\nMimeType=x-scheme-handler/paipureview;\n"
    );
    if std::fs::write(&desktop_path, content).is_ok() {
        let _ = Command::new("xdg-mime")
            .args(["default", desktop_name, "x-scheme-handler/paipureview"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[cfg(target_os = "macos")]
fn register_desktop_url_protocol() {
    // Registered declaratively via CFBundleURLTypes in Info.plist
}

#[cfg(target_os = "windows")]
fn register_desktop_url_protocol() {
    register_windows_url_protocol();
}

fn current_desktop_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "windows"
    }
}

#[tauri::command]
fn desktop_get_app_info() -> Value {
    let store_build = cfg!(feature = "store-build");
    json!({
        "versionName": env!("CARGO_PKG_VERSION"),
        "versionCode": 0,
        "platform": current_desktop_platform(),
        "arch": std::env::consts::ARCH,
        "nativeEngine": true,
        "mikiriNativeEngine": true,
        "storeBuild": store_build,
        "selfUpdateEnabled": !store_build,
        "cpuIsa": active_isa(),
        "logicalCores": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4),
    })
}

#[tauri::command]
fn desktop_consume_pending_auth(auth: State<'_, AuthState>) -> String {
    auth.pending_payload
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .unwrap_or_default()
}

#[tauri::command]
fn desktop_consume_pending_file(file_state: State<'_, FileOpenState>) -> Option<Value> {
    file_state
        .pending_file
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .map(|(name, content)| json!({ "name": name, "content": content }))
}

#[tauri::command]
fn desktop_open_external_url(url: String) -> Result<(), String> {
    open_external_url(&url)
}

#[tauri::command]
async fn desktop_read_clipboard_text(max_chars: Option<usize>) -> Option<String> {
    const MAX_CLIPBOARD_CHARS: usize = 4 * 1024 * 1024;
    let limit = max_chars
        .unwrap_or(MAX_CLIPBOARD_CHARS)
        .clamp(1, MAX_CLIPBOARD_CHARS);
    tauri::async_runtime::spawn_blocking(move || win_clipboard::read_text(limit))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
fn desktop_set_zoom(window: tauri::WebviewWindow, scale: f64) -> Result<f64, String> {
    let clamped = scale.clamp(0.6, 1.6);
    window
        .set_zoom(clamped)
        .map_err(|e| format!("화면 배율 변경 실패: {e}"))?;
    Ok(clamped)
}

#[tauri::command]
fn desktop_get_fullscreen(window: tauri::WebviewWindow) -> bool {
    let fs = window.is_fullscreen().unwrap_or(false);
    MAIN_WINDOW_LAST_FULLSCREEN.store(fs, Ordering::Release);
    fs
}

#[tauri::command]
fn desktop_set_fullscreen(window: tauri::WebviewWindow, enabled: bool) -> Result<bool, String> {
    if !enabled {
        let _ = window.set_fullscreen(false);
    } else {
        let _ = window.set_fullscreen(true);
    }
    let actual = window.is_fullscreen().unwrap_or(enabled);
    MAIN_WINDOW_LAST_FULLSCREEN.store(actual, Ordering::Release);
    let _ = window
        .app_handle()
        .emit_to("main", "paipu-native-fullscreen", actual);
    Ok(actual)
}

#[tauri::command]
fn desktop_set_window_size(
    window: tauri::WebviewWindow,
    width: u32,
    height: u32,
) -> Result<(u32, u32), String> {
    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
        MAIN_WINDOW_LAST_FULLSCREEN.store(false, Ordering::Release);
        let _ = window
            .app_handle()
            .emit_to("main", "paipu-native-fullscreen", false);
    }
    let _ = window.unmaximize();
    let mut w = width.clamp(640, 7680);
    let mut h = height.clamp(480, 4320);
    if let Ok(Some(mon)) = window.current_monitor() {
        let ms = mon.size();
        let max_w = ms.width.max(640);
        let max_h = ms.height.saturating_sub(40).max(480);
        if w > max_w || h > max_h {
            let scale = (max_w as f64 / w as f64).min(max_h as f64 / h as f64);
            w = ((w as f64 * scale).round() as u32).max(640);
            h = ((h as f64 * scale).round() as u32).max(480);
        }
    }
    window
        .set_size(Size::Physical(PhysicalSize::new(w, h)))
        .map_err(|e| format!("창 크기 변경 실패: {e}"))?;
    let _ = window.center();
    Ok((w, h))
}

#[tauri::command]
fn desktop_set_aspect_lock(
    window: tauri::WebviewWindow,
    ratio: Option<f64>,
) -> Result<Option<f64>, String> {
    let clean = ratio.filter(|r| r.is_finite() && *r >= 0.5 && *r <= 4.0);
    LOCKED_ASPECT_RATIO_BITS.store(clean.map(f64::to_bits).unwrap_or(0), Ordering::Relaxed);
    if let Some(r) = clean {
        if !window.is_maximized().unwrap_or(false) && !window.is_fullscreen().unwrap_or(false) {
            if let Ok(cur) = window.inner_size() {
                let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
                let min_w = (900.0 * scale).ceil();
                let min_h = (640.0 * scale).ceil();
                let eff_min_h = min_h.max(min_w / r);
                let eff_min_w = eff_min_h * r;
                let mut w = (cur.width as f64).max(eff_min_w);
                let mut h = w / r;
                if let Ok(Some(mon)) = window.current_monitor() {
                    let ms = mon.size();
                    let max_w = (ms.width as f64).max(eff_min_w);
                    let max_h = (ms.height.saturating_sub(40) as f64).max(eff_min_h);
                    if w > max_w || h > max_h {
                        let fit = (max_w / w).min(max_h / h);
                        w = (w * fit).max(eff_min_w);
                        h = (w / r).max(eff_min_h);
                    }
                }
                let tw = w.round() as u32;
                let th = h.round() as u32;
                if (tw as i64 - cur.width as i64).abs() > 2
                    || (th as i64 - cur.height as i64).abs() > 2
                {
                    let _ = window.set_size(Size::Physical(PhysicalSize::new(tw, th)));
                }
            }
        }
    }
    Ok(clean)
}

#[tauri::command]
async fn desktop_has_native_model(
    app: AppHandle,
    model_id: String,
    expected_size: u64,
    expected_sha256: String,
) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        has_verified_model(&app, &model_id, expected_size, &expected_sha256)
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
fn desktop_write_model_chunk(
    app: AppHandle,
    cache: State<'_, EngineCache>,
    model_id: String,
    base64_chunk: String,
    append: bool,
) -> Result<bool, String> {
    write_model_chunk(&app, &cache, &model_id, &base64_chunk, append)?;
    Ok(true)
}

#[tauri::command]
fn desktop_delete_native_model(app: AppHandle, cache: State<'_, EngineCache>, model_id: String) {
    delete_model_file(&app, &cache, &model_id);
}

#[tauri::command]
async fn desktop_download_official_model(model_id: String) -> Result<tauri::ipc::Response, String> {
    let bytes =
        tauri::async_runtime::spawn_blocking(move || download_official_model_bytes(&model_id))
            .await
            .map_err(|e| format!("Download task failed: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn desktop_http_fetch(
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body_b64: Option<String>,
) -> Result<NativeHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        native_http_fetch(&url, &method, headers, body_b64)
    })
    .await
    .map_err(|e| format!("HTTP task failed: {e}"))?
}

#[tauri::command]
async fn desktop_run_native_review(
    app: AppHandle,
    cb_id: String,
    engine: String,
    model_id: String,
    model_json: String,
    rounds_json: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_native_rust_review(&app, &cb_id, &engine, &model_id, &model_json, &rounds_json)
    })
    .await
    .map_err(|e| format!("Native review task failed: {e}"))?
}

#[tauri::command]
async fn desktop_run_native_whatif(
    app: AppHandle,
    engine: String,
    model_id: String,
    model_json: String,
    req_json: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_native_rust_whatif(&app, &engine, &model_id, &model_json, &req_json)
    })
    .await
    .map_err(|e| format!("Native What-If task failed: {e}"))?
}

#[tauri::command]
async fn desktop_run_native_miai_review(
    app: AppHandle,
    cb_id: String,
    model_id: String,
    bot: String,
    east_only: bool,
    top_k: i32,
    seats: Vec<i32>,
    rounds_events: Vec<Value>,
) -> Result<Value, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app_clone.state::<EngineCache>();
        run_native_miai_review(
            &app_clone,
            &cache,
            &cb_id,
            &model_id,
            &bot,
            east_only,
            top_k,
            seats,
            rounds_events,
        )
    })
    .await
    .map_err(|e| format!("Native Miai task failed: {e}"))?
}

#[tauri::command]
async fn desktop_run_native_miai_whatif(
    app: AppHandle,
    model_id: String,
    seat: i32,
    east_only: bool,
    bot: String,
    top_k: i32,
    events_json: String,
) -> Result<Value, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app_clone.state::<EngineCache>();
        run_native_miai_whatif(
            &app_clone,
            &cache,
            &model_id,
            seat,
            east_only,
            &bot,
            top_k,
            &events_json,
        )
    })
    .await
    .map_err(|e| format!("Native Miai What-If task failed: {e}"))?
}

#[tauri::command]
fn desktop_save_download_file(app: AppHandle, filename: String, content: String) -> Result<String, String> {
    if content.len() > 16 * 1024 * 1024 {
        return Err("파일 크기가 너무 큽니다 (최대 16MB)".to_string());
    }
    let sanitized: String = filename
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = sanitized.trim_start_matches('.');
    let safe_name = if trimmed.is_empty() {
        "paipu.jsonl".to_string()
    } else {
        trimmed.chars().take(120).collect()
    };
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| format!("다운로드 폴더 확인 실패: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("다운로드 폴더 생성 실패: {e}"))?;
    let target = dir.join(&safe_name);
    std::fs::write(&target, content.as_bytes()).map_err(|e| format!("파일 저장 실패: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
async fn desktop_check_update() -> Result<DesktopUpdateInfo, String> {
    if cfg!(feature = "store-build") {
        let cur = env!("CARGO_PKG_VERSION").to_string();
        return Ok(DesktopUpdateInfo {
            current_version: cur.clone(),
            latest_version: cur,
            has_update: false,
            apk_url: String::new(),
            release_notes: String::new(),
            releases: Vec::new(),
        });
    }
    tauri::async_runtime::spawn_blocking(check_latest_desktop_release)
        .await
        .map_err(|e| format!("Update check task failed: {e}"))?
}

#[tauri::command]
async fn desktop_download_and_install_update(
    app: AppHandle,
    cb_id: String,
    apk_url: String,
    version: String,
) -> Result<bool, String> {
    if cfg!(feature = "store-build") {
        return Err("Microsoft Store 버전은 스토어에서 자동으로 업데이트됩니다.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        download_and_install_desktop_update(&app, &cb_id, &apk_url, &version)?;
        Ok(true)
    })
    .await
    .map_err(|e| format!("Update install task failed: {e}"))?
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn handle_opened_urls(app: &AppHandle, urls: &[url::Url]) {
    let mut handled = false;
    for url in urls {
        if url.scheme() == "paipureview" {
            if let Some(payload) = extract_auth_payload(url.as_str()) {
                if let Ok(mut g) = app.state::<AuthState>().pending_payload.lock() {
                    *g = Some(payload);
                }
                let _ = app.emit_to("main", "paipu-native-auth", ());
                handled = true;
            }
        } else if url.scheme() == "file" {
            if let Ok(path) = url.to_file_path() {
                if let Some(path_str) = path.to_str() {
                    if let Some(file) = extract_paipu_file_payload(path_str, None) {
                        if let Ok(mut g) = app.state::<FileOpenState>().pending_file.lock() {
                            *g = Some(file);
                        }
                        let _ = app.emit_to("main", "paipu-native-open-file", ());
                        handled = true;
                    }
                }
            }
        }
    }
    if handled {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.set_focus();
            emit_native_focus(app);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    register_desktop_url_protocol();
    let mut args = std::env::args_os().skip(1);
    let input = args
        .next()
        .filter(|_| args.next().is_none())
        .and_then(|a| a.into_string().ok());
    let initial_auth = input.as_deref().and_then(extract_auth_payload);
    let initial_file = input
        .as_deref()
        .and_then(|arg| extract_paipu_file_payload(arg, std::env::current_dir().ok().as_deref()));

    let app = tauri::Builder::default()
        .manage(EngineCache::default())
        .manage(AuthState {
            pending_payload: Mutex::new(initial_auth),
        })
        .manage(FileOpenState {
            pending_file: Mutex::new(initial_file),
        })
        .setup(|app| {
            updater::cleanup_old_installers(app.handle());
            if let Some(win) = app.get_webview_window("main") {
                window_state::restore_window_state(app.handle(), &win);
                MAIN_WINDOW_LAST_FULLSCREEN
                    .store(win.is_fullscreen().unwrap_or(false), Ordering::Release);
                win_aspect::install(app.handle(), &win);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::CloseRequested { .. } => {
                        if let Some(wv) = window.app_handle().get_webview_window("main") {
                            window_state::save_window_state(window.app_handle(), &wv);
                        }
                    }
                    WindowEvent::Focused(true) => {
                        MAIN_WINDOW_WAS_MINIMIZED.store(false, Ordering::Release);
                        emit_native_focus(window.app_handle());
                    }
                    WindowEvent::Resized(size) => {
                        let minimized = size.width == 0
                            || size.height == 0
                            || window.is_minimized().unwrap_or(false);
                        if minimized {
                            MAIN_WINDOW_WAS_MINIMIZED.store(true, Ordering::Release);
                        } else {
                            if MAIN_WINDOW_WAS_MINIMIZED.swap(false, Ordering::AcqRel) {
                                emit_native_focus(window.app_handle());
                            }
                            let is_fs = window.is_fullscreen().unwrap_or(false);
                            emit_fullscreen_state(window.app_handle(), is_fs);
                            #[cfg(not(target_os = "windows"))]
                            {
                                let bits = LOCKED_ASPECT_RATIO_BITS.load(Ordering::Relaxed);
                                if bits != 0
                                    && !is_fs
                                    && !window.is_maximized().unwrap_or(false)
                                    && !ASPECT_RESIZE_IN_FLIGHT.swap(true, Ordering::AcqRel)
                                {
                                    let ratio = f64::from_bits(bits);
                                    if ratio.is_finite() && (0.5..=4.0).contains(&ratio) {
                                        let target_h =
                                            ((size.width as f64) / ratio).round().max(480.0) as u32;
                                        if (target_h as i64 - size.height as i64).abs() > 3 {
                                            let _ = window.set_size(Size::Physical(
                                                PhysicalSize::new(size.width, target_h),
                                            ));
                                        }
                                    }
                                    ASPECT_RESIZE_IN_FLIGHT.store(false, Ordering::Release);
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        })
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            if let [_, arg] = argv.as_slice() {
                if let Some(payload) = extract_auth_payload(arg) {
                    if let Ok(mut g) = app.state::<AuthState>().pending_payload.lock() {
                        *g = Some(payload);
                    }
                    let _ = app.emit_to("main", "paipu-native-auth", ());
                } else if let Some(file) = extract_paipu_file_payload(arg, Some(Path::new(&cwd))) {
                    if let Ok(mut g) = app.state::<FileOpenState>().pending_file.lock() {
                        *g = Some(file);
                    }
                    let _ = app.emit_to("main", "paipu-native-open-file", ());
                }
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
                emit_native_focus(app);
            }
        }))
        .invoke_handler(tauri::generate_handler![
            desktop_get_app_info,
            desktop_consume_pending_auth,
            desktop_consume_pending_file,
            desktop_open_external_url,
            desktop_read_clipboard_text,
            desktop_set_zoom,
            desktop_get_fullscreen,
            desktop_set_fullscreen,
            desktop_set_window_size,
            desktop_set_aspect_lock,
            desktop_has_native_model,
            desktop_write_model_chunk,
            desktop_delete_native_model,
            desktop_download_official_model,
            desktop_http_fetch,
            desktop_run_native_review,
            desktop_run_native_whatif,
            desktop_run_native_miai_review,
            desktop_run_native_miai_whatif,
            desktop_save_download_file,
            desktop_check_update,
            desktop_download_and_install_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building paipu-review desktop");

    app.run(|_app_handle, _event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = _event {
            handle_opened_urls(_app_handle, &urls);
        }
    });
}

#[cfg(test)]
mod input_tests {
    use super::*;

    #[test]
    fn callback_contract() {
        assert_eq!(
            extract_auth_payload("paipureview://auth#auth_code=sample&auth_provider=github")
                .as_deref(),
            Some("auth_code=sample&auth_provider=github")
        );
        assert_eq!(
            extract_auth_payload(
                "paipureview://auth?auth_code=sample&auth_provider=discord#auth_code=sample&auth_provider=discord"
            )
            .as_deref(),
            Some("auth_code=sample&auth_provider=discord")
        );
        assert!(extract_auth_payload("paipureview://auth/?auth_linked=discord").is_some());
        for input in [
            "paipureview://auth",
            "paipureview://auth#auth_token=unused",
            "paipureview://auth#auth_code=a&auth_code=b",
            "paipureview://auth/path#auth_code=code",
            "paipureview://auth?auth_code=a#auth_linked=github",
            "paipureview://auth?auth_code=a#auth_code=b",
        ] {
            assert!(extract_auth_payload(input).is_none());
        }
    }

    #[test]
    fn sizing_rect_preserves_ratio_and_anchor() {
        let ratio = 16.0 / 9.0;
        let chrome_w = 16;
        let chrome_h = 39;

        // Right edge drag keeps left & top anchored
        let mut r = WinRect { left: 100, top: 80, right: 100 + 1600 + chrome_w, bottom: 80 + 700 + chrome_h };
        assert!(constrain_sizing_rect(&mut r, WMSZ_RIGHT, chrome_w, chrome_h, 900, 640, ratio));
        assert_eq!(r.left, 100);
        assert_eq!(r.top, 80);
        assert_eq!((r.right - r.left) - chrome_w, 1600);
        assert_eq!((r.bottom - r.top) - chrome_h, 900);

        // Top-left corner drag keeps bottom-right anchored
        let mut tl = WinRect { left: 200, top: 200, right: 1800 + chrome_w, bottom: 1100 + chrome_h };
        let orig_right = tl.right;
        let orig_bottom = tl.bottom;
        assert!(constrain_sizing_rect(&mut tl, WMSZ_TOPLEFT, chrome_w, chrome_h, 900, 640, ratio));
        assert_eq!(tl.right, orig_right);
        assert_eq!(tl.bottom, orig_bottom);
        let cw = (tl.right - tl.left) - chrome_w;
        let ch = (tl.bottom - tl.top) - chrome_h;
        assert!(((cw as f64 / ch as f64) - ratio).abs() < 0.01);

        // Minimum clamp respects min_client_h=640 for 16:9 -> client_w >= 1138
        let mut small = WinRect { left: 0, top: 0, right: 500 + chrome_w, bottom: 400 + chrome_h };
        assert!(constrain_sizing_rect(&mut small, WMSZ_BOTTOMRIGHT, chrome_w, chrome_h, 900, 640, ratio));
        assert!((small.bottom - small.top) - chrome_h >= 640);
        assert!((small.right - small.left) - chrome_w >= 1137);
    }

    #[test]
    fn only_bounded_json_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("정상 패보.JSONL");
        std::fs::write(&file, "{}\n").unwrap();
        assert_eq!(
            extract_paipu_file_payload(file.to_str().unwrap(), None)
                .unwrap()
                .1,
            "{}\n"
        );
        let second = tempfile::tempdir().unwrap();
        let name = file.file_name().unwrap().to_str().unwrap();
        std::fs::write(second.path().join(name), "[]").unwrap();
        assert_eq!(
            extract_paipu_file_payload(name, Some(second.path()))
                .unwrap()
                .1,
            "[]"
        );
        assert!(extract_paipu_file_payload(name, Some(Path::new("."))).is_none());
        assert!(extract_paipu_file_payload(name, None).is_none());
        std::fs::write(&file, "").unwrap();
        assert!(extract_paipu_file_payload(file.to_str().unwrap(), None).is_none());
        assert!(local_file_path("config.txt").is_none());
    }

    #[test]
    fn clipboard_utf16_slice_decoding() {
        let mut url: Vec<u16> = "https://mahjongsoul.game.yo-star.com/?paipu=260101-abcdef"
            .encode_utf16()
            .collect();
        url.push(0);
        url.push(b'X' as u16); // padding after NUL must be ignored
        assert_eq!(
            decode_utf16_clipboard_slice(&url, 2048).as_deref(),
            Some("https://mahjongsoul.game.yo-star.com/?paipu=260101-abcdef")
        );

        let mut ko: Vec<u16> = "패보 링크".encode_utf16().collect();
        ko.push(0);
        assert_eq!(decode_utf16_clipboard_slice(&ko, 16).as_deref(), Some("패보 링크"));

        assert_eq!(decode_utf16_clipboard_slice(&[0], 16).as_deref(), Some(""));

        let no_nul: Vec<u16> = "abcd".encode_utf16().collect();
        assert_eq!(decode_utf16_clipboard_slice(&no_nul, 4).as_deref(), Some("abcd"));
        assert!(decode_utf16_clipboard_slice(&no_nul, 3).is_none());
    }
}
