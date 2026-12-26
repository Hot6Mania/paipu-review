mod engines;
mod mikiri_ffi;
mod proxy;
mod updater;
mod window_state;

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

use crate::engines::{
    delete_model_file, has_model_with_size, run_native_miai_review, run_native_miai_whatif,
    run_native_rust_review, run_native_rust_whatif, write_model_chunk, EngineCache,
};
use crate::mikiri_ffi::active_isa;
use crate::proxy::{download_official_model_bytes, native_http_fetch, open_external_url, NativeHttpResponse};
use crate::updater::{check_latest_windows_release, download_and_install_windows_update, DesktopUpdateInfo};

#[derive(Default)]
struct AuthState {
    pending_payload: Mutex<Option<String>>,
}

#[derive(Default)]
struct FileOpenState {
    pending_file: Mutex<Option<(String, String)>>,
}

fn extract_paipu_file_payload(arg: &str) -> Option<(String, String)> {
    let trimmed = arg.trim().trim_matches('"');
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.contains("://") {
        return None;
    }
    let path = Path::new(trimmed);
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if ext != "json" && ext != "jsonl" {
        return None;
    }
    let meta = std::fs::metadata(path).ok()?;
    const MAX_OPEN_FILE_BYTES: u64 = 15 * 1024 * 1024;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_OPEN_FILE_BYTES {
        return None;
    }
    let content = std::fs::read_to_string(path).ok()?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("opened_paipu.jsonl")
        .to_string();
    Some((name, content))
}

fn extract_auth_payload(arg: &str) -> Option<String> {
    let trimmed = arg.trim().trim_matches('"');
    if trimmed.len() > 2048 || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let low = trimmed.to_ascii_lowercase();
    let prefix = "paipureview://auth";
    if !low.starts_with(prefix) {
        return None;
    }
    let rest = trimmed[prefix.len()..].trim_start_matches('/');
    if let Some(frag) = rest.strip_prefix('#') {
        let s = frag.trim();
        if !s.is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(query) = rest.strip_prefix('?') {
        let s = query.trim();
        if !s.is_empty() {
            return Some(s.to_string());
        }
    }
    None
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
fn desktop_has_native_model(app: AppHandle, model_id: String, expected_size: u64) -> bool {
    has_model_with_size(&app, &model_id, expected_size)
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
async fn desktop_download_official_model(
    app: AppHandle,
    model_id: String,
) -> Result<tauri::ipc::Response, String> {
    let app_clone = app.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let cache = app_clone.state::<EngineCache>();
        download_official_model_bytes(&app_clone, &cache, &model_id)
    })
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
    tauri::async_runtime::spawn_blocking(move || native_http_fetch(&url, &method, headers, body_b64))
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
    let initial_auth = std::env::args().skip(1).find_map(|a| extract_auth_payload(&a));
    let initial_file = std::env::args().skip(1).find_map(|a| extract_paipu_file_payload(&a));

    tauri::Builder::default()
        .manage(EngineCache::default())
        .manage(AuthState {
            pending_payload: Mutex::new(initial_auth),
        })
        .manage(FileOpenState {
            pending_file: Mutex::new(initial_file),
        })
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                window_state::restore_window_state(app.handle(), &win);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if matches!(event, WindowEvent::CloseRequested { .. }) {
                    if let Some(wv) = window.app_handle().get_webview_window("main") {
                        window_state::save_window_state(window.app_handle(), &wv);
                    }
                }
            }
        })
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(payload) = argv.iter().skip(1).find_map(|a| extract_auth_payload(a)) {
                if let Ok(mut g) = app.state::<AuthState>().pending_payload.lock() {
                    *g = Some(payload.clone());
                }
                let _ = app.emit("paipu-native-auth", payload);
            } else if let Some((name, content)) = argv.iter().skip(1).find_map(|a| extract_paipu_file_payload(a)) {
                if let Ok(mut g) = app.state::<FileOpenState>().pending_file.lock() {
                    *g = Some((name.clone(), content.clone()));
                }
                let _ = app.emit("paipu-native-open-file", json!({ "name": name, "content": content }));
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
