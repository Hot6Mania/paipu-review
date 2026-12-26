use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::process::Command;

use base64::Engine as _;
use serde::Serialize;
use tauri::AppHandle;

use crate::engines::{model_file_path, EngineCache};

const ALLOWED_MODELS: &[(&str, &str, &str)] = &[
    (
        "prism-4p-v760",
        "https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-v760/epsilon-prism-v760.zip",
        "epsilon-prism-v760.zip",
    ),
    (
        "prism-3p-u3-v413",
        "https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-3p-u3-v413/epsilon-prism-3p-u3-v413.zip",
        "epsilon-prism-3p-u3-v413.zip",
    ),
    (
        "miai-4p-2613",
        "https://github.com/nanomena/mikiri/releases/download/v2613/riichi-4p-2613.safetensors",
        "riichi-4p-2613.safetensors",
    ),
    (
        "miai-4p-h-2613",
        "https://github.com/nanomena/mikiri/releases/download/v2613/riichi-4p-H-2613.safetensors",
        "riichi-4p-H-2613.safetensors",
    ),
    (
        "miai-3p-2613",
        "https://github.com/nanomena/mikiri/releases/download/v2613/riichi-3p-2613.safetensors",
        "riichi-3p-2613.safetensors",
    ),
    (
        "pxr-4p-7m-v1.2",
        "https://github.com/ShintaroMinami/pxr-mahjong/releases/download/models/pxr_7M_v1.2.pt",
        "pxr_7M_v1.2.pt",
    ),
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body_b64: String,
}

/// Downloads an official model from GitHub Releases directly into `%LOCALAPPDATA%/paipu-review/models/<id>.bin`
/// AND returns the raw bytes so WebView2's Model Vault can index it with zero CORS issues.
pub fn download_official_model_bytes(
    app: &AppHandle,
    cache: &EngineCache,
    model_id: &str,
) -> Result<Vec<u8>, String> {
    let (_, url, _) = ALLOWED_MODELS
        .iter()
        .find(|(id, _, _)| *id == model_id)
        .ok_or_else(|| format!("Unknown model id: {model_id}"))?;

    let resp = ureq::get(url)
        .set("User-Agent", &format!("paipu-review-windows/{}", env!("CARGO_PKG_VERSION")))
        .set("Accept", "application/octet-stream,*/*")
        .call()
        .map_err(|e| format!("모델 다운로드 실패: {e}"))?;

    let mut bytes = Vec::new();
    resp.into_reader()
        .read_to_end(&mut bytes)
        .map_err(|e| format!("모델 읽기 실패: {e}"))?;

    // Save directly to native models dir so native inference starts immediately without re-copying.
    cache.evict(model_id);
    if let Ok(dest) = model_file_path(app, model_id) {
        let tmp = dest.with_extension("tmp");
        if let Ok(mut f) = File::create(&tmp) {
            if f.write_all(&bytes).is_ok() && f.flush().is_ok() {
                drop(f);
                let _ = fs::rename(&tmp, &dest);
            } else {
                let _ = fs::remove_file(&tmp);
            }
        }
    }

    Ok(bytes)
}

/// CORS-free native HTTP relay for `paipu-converter` (paipu convert + OAuth exchange + cloud sync).
pub fn native_http_fetch(
    url: &str,
    method: &str,
    headers: HashMap<String, String>,
    body_b64: Option<String>,
) -> Result<NativeHttpResponse, String> {
    if !(url.starts_with("https://")
        || url.starts_with("http://127.0.0.1")
        || url.starts_with("http://localhost"))
    {
        return Err("허용되지 않은 URL 스킴입니다.".to_string());
    }

    let mut req = ureq::request(method, url)
        .set("User-Agent", &format!("paipu-review-windows/{}", env!("CARGO_PKG_VERSION")));

    for (k, v) in headers {
        let low = k.to_ascii_lowercase();
        if low == "origin" || low == "host" || low == "content-length" {
            continue;
        }
        req = req.set(&k, &v);
    }

    let call_res = if let Some(b64) = body_b64 {
        let raw = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("Request body decode failed: {e}"))?;
        req.send_bytes(&raw)
    } else {
        req.call()
    };

    let resp = match call_res {
        Ok(r) => r,
        Err(ureq::Error::Status(_, r)) => r,
        Err(e) => return Err(format!("네트워크 요청 실패: {e}")),
    };

    let status = resp.status();
    let mut out_headers = HashMap::new();
    for name in resp.headers_names() {
        if let Some(val) = resp.header(&name) {
            out_headers.insert(name.to_ascii_lowercase(), val.to_string());
        }
    }

    let mut body = Vec::new();
    let _ = resp.into_reader().read_to_end(&mut body);
    let out_b64 = base64::engine::general_purpose::STANDARD.encode(&body);

    Ok(NativeHttpResponse {
        status,
        headers: out_headers,
        body_b64: out_b64,
    })
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Only http/https URLs can be opened externally".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // Escape `&` for cmd.exe start so OAuth query params (`?redirect=...&foo=...`) stay intact!
        let escaped = url.replace('&', "^&");
        Command::new("cmd")
            .args(["/C", "start", "", &escaped])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("브라우저 열기 실패: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }
    Ok(())
}
