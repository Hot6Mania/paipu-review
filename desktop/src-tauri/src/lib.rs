mod engines;
mod mikiri_ffi;
mod proxy;
mod updater;
mod window_state;

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;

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
    check_latest_windows_release, download_and_install_windows_update, DesktopUpdateInfo,
};

#[derive(Default)]
struct AuthState {
    pending_payload: Mutex<Option<String>>,
}

#[derive(Default)]
struct FileOpenState {
    pending_file: Mutex<Option<(String, String)>>,
}

struct AspectLockState {
    ratio: Mutex<Option<f64>>,
    adjusting: AtomicBool,
    last_w: AtomicU32,
    last_h: AtomicU32,
}

impl Default for AspectLockState {
    fn default() -> Self {
        Self {
            ratio: Mutex::new(None),
            adjusting: AtomicBool::new(false),
            last_w: AtomicU32::new(0),
            last_h: AtomicU32::new(0),
        }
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

#[cfg(not(target_os = "windows"))]
fn register_windows_url_protocol() {}

#[tauri::command]
fn desktop_get_app_info() -> Value {
    json!({
        "versionName": env!("CARGO_PKG_VERSION"),
        "versionCode": 0,
        "platform": "windows",
        "nativeEngine": true,
        "mikiriNativeEngine": true,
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
fn desktop_set_zoom(window: tauri::WebviewWindow, scale: f64) -> Result<f64, String> {
    let clamped = scale.clamp(0.6, 1.6);
    window
        .set_zoom(clamped)
        .map_err(|e| format!("화면 배율 변경 실패: {e}"))?;
    Ok(clamped)
}

#[tauri::command]
fn desktop_set_window_size(
    state: State<'_, AspectLockState>,
    window: tauri::WebviewWindow,
    width: u32,
    height: u32,
) -> Result<(u32, u32), String> {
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
    state.adjusting.store(true, Ordering::SeqCst);
    state.last_w.store(w, Ordering::SeqCst);
    state.last_h.store(h, Ordering::SeqCst);
    let res = window
        .set_size(Size::Physical(PhysicalSize::new(w, h)))
        .map_err(|e| format!("창 크기 변경 실패: {e}"));
    let _ = window.center();
    state.adjusting.store(false, Ordering::SeqCst);
    res?;
    Ok((w, h))
}

#[tauri::command]
fn desktop_set_aspect_lock(
    state: State<'_, AspectLockState>,
    window: tauri::WebviewWindow,
    ratio: Option<f64>,
) -> Result<Option<f64>, String> {
    let clean = ratio.filter(|r| r.is_finite() && *r >= 0.5 && *r <= 4.0);
    if let Ok(mut g) = state.ratio.lock() {
        *g = clean;
    }
    if let Some(r) = clean {
        if !window.is_maximized().unwrap_or(false) {
            if let Ok(cur) = window.inner_size() {
                let w = cur.width.max(640);
                let target_h = ((w as f64 / r).round() as u32).clamp(480, 4320);
                if (target_h as i64 - cur.height as i64).abs() > 2 {
                    state.adjusting.store(true, Ordering::SeqCst);
                    state.last_w.store(w, Ordering::SeqCst);
                    state.last_h.store(target_h, Ordering::SeqCst);
                    let _ = window.set_size(Size::Physical(PhysicalSize::new(w, target_h)));
                    state.adjusting.store(false, Ordering::SeqCst);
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
async fn desktop_check_update() -> Result<DesktopUpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(check_latest_windows_release)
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
    tauri::async_runtime::spawn_blocking(move || {
        download_and_install_windows_update(&app, &cb_id, &apk_url, &version)?;
        Ok(true)
    })
    .await
    .map_err(|e| format!("Update install task failed: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    register_windows_url_protocol();
    let mut args = std::env::args_os().skip(1);
    let input = args
        .next()
        .filter(|_| args.next().is_none())
        .and_then(|a| a.into_string().ok());
    let initial_auth = input.as_deref().and_then(extract_auth_payload);
    let initial_file = input
        .as_deref()
        .and_then(|arg| extract_paipu_file_payload(arg, std::env::current_dir().ok().as_deref()));

    tauri::Builder::default()
        .manage(EngineCache::default())
        .manage(AspectLockState::default())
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
                    WindowEvent::Resized(sz) => {
                        let st = window.app_handle().state::<AspectLockState>();
                        if st.adjusting.load(Ordering::SeqCst) {
                            return;
                        }
                        let locked_ratio = st.ratio.lock().ok().and_then(|g| *g);
                        if let Some(r) = locked_ratio {
                            if sz.width >= 320 && sz.height >= 240 {
                                if let Some(wv) = window.app_handle().get_webview_window("main") {
                                    if wv.is_maximized().unwrap_or(false) {
                                        return;
                                    }
                                    let prev_w = st.last_w.load(Ordering::SeqCst);
                                    let prev_h = st.last_h.load(Ordering::SeqCst);
                                    let dw = (sz.width as i64 - prev_w as i64).abs();
                                    let dh = (sz.height as i64 - prev_h as i64).abs();
                                    let (tw, th) = if dh > dw && prev_w > 0 {
                                        let h = sz.height.clamp(480, 4320);
                                        let w = ((h as f64 * r).round() as u32).clamp(640, 7680);
                                        (w, h)
                                    } else {
                                        let w = sz.width.clamp(640, 7680);
                                        let h = ((w as f64 / r).round() as u32).clamp(480, 4320);
                                        (w, h)
                                    };
                                    if (tw as i64 - sz.width as i64).abs() > 2
                                        || (th as i64 - sz.height as i64).abs() > 2
                                    {
                                        st.adjusting.store(true, Ordering::SeqCst);
                                        st.last_w.store(tw, Ordering::SeqCst);
                                        st.last_h.store(th, Ordering::SeqCst);
                                        let _ = wv.set_size(Size::Physical(PhysicalSize::new(tw, th)));
                                        st.adjusting.store(false, Ordering::SeqCst);
                                    } else {
                                        st.last_w.store(sz.width, Ordering::SeqCst);
                                        st.last_h.store(sz.height, Ordering::SeqCst);
                                    }
                                }
                            }
                        } else {
                            st.last_w.store(sz.width, Ordering::SeqCst);
                            st.last_h.store(sz.height, Ordering::SeqCst);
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
            }
        }))
        .invoke_handler(tauri::generate_handler![
            desktop_get_app_info,
            desktop_consume_pending_auth,
            desktop_consume_pending_file,
            desktop_open_external_url,
            desktop_set_zoom,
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
            desktop_check_update,
            desktop_download_and_install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running paipu-review desktop");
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
        assert!(extract_auth_payload("paipureview://auth/?auth_linked=discord").is_some());
        for input in [
            "paipureview://auth",
            "paipureview://auth#auth_token=unused",
            "paipureview://auth#auth_code=a&auth_code=b",
            "paipureview://auth/path#auth_code=code",
            "paipureview://auth?auth_code=a#auth_linked=github",
        ] {
            assert!(extract_auth_payload(input).is_none());
        }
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
}
