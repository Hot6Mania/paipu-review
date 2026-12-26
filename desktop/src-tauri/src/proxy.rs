use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;
use tauri::AppHandle;

use crate::engines::{model_file_path, EngineCache};

const MAX_MODEL_BYTES: usize = 256 * 1024 * 1024; // 256 MB cap
const MAX_HTTP_REQ_BYTES: usize = 32 * 1024 * 1024; // 32 MB cap
const MAX_HTTP_RESP_BYTES: usize = 64 * 1024 * 1024; // 64 MB cap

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

fn extract_scheme_and_host(url: &str) -> Option<(String, String)> {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.len() > 4096
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let (scheme, rest) = trimmed.split_once("://")?;
    let scheme_low = scheme.to_ascii_lowercase();
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let host = if authority.starts_with('[') {
        authority.split(']').next()?.trim_start_matches('[')
    } else {
        authority.split(':').next()?
    };
    if host.is_empty() {
        return None;
    }
    Some((scheme_low, host.to_ascii_lowercase()))
}

pub fn is_trusted_github_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h == "github.com" || h == "githubusercontent.com" || h.ends_with(".githubusercontent.com")
}

fn is_blocked_metadata_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h == "169.254.169.254"
        || h.starts_with("169.254.")
        || h == "metadata.google.internal"
        || h == "metadata"
}

fn is_allowed_http_fetch_url(url: &str) -> bool {
    let Some((scheme, host)) = extract_scheme_and_host(url) else {
        return false;
    };
    if is_blocked_metadata_host(&host) {
        return false;
    }
    match scheme.as_str() {
        "https" => true,
        // Allow plain HTTP strictly for exact local development loopback hosts
        "http" => host == "127.0.0.1" || host == "localhost" || host == "::1",
        _ => false,
    }
}

/// Downloads an official model from GitHub Releases directly into `%LOCALAPPDATA%/paipu-review/models/<id>.bin`
/// AND returns the raw bytes so WebView2's Model Vault can index it with zero CORS issues.
pub fn download_official_model_bytes(
    app: &AppHandle,
    cache: &EngineCache,
    model_id: &str,
) -> Result<Vec<u8>, String> {
    let (_, initial_url, _) = ALLOWED_MODELS
        .iter()
        .find(|(id, _, _)| *id == model_id)
        .ok_or_else(|| format!("Unknown model id: {model_id}"))?;

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(120))
        .redirects(0)
        .build();

    let mut current_url = (*initial_url).to_string();
    let resp = {
        let mut final_resp = None;
        for _ in 0..6 {
            let Some((scheme, host)) = extract_scheme_and_host(&current_url) else {
                return Err("허용되지 않은 다운로드 URL입니다.".to_string());
            };
            if scheme != "https" || !is_trusted_github_host(&host) {
                return Err(format!("허용되지 않은 다운로드 호스트입니다: {host}"));
            }
            let r = match agent
                .get(&current_url)
                .set("User-Agent", &format!("paipu-review-windows/{}", env!("CARGO_PKG_VERSION")))
                .set("Accept", "application/octet-stream,*/*")
                .call()
            {
                Ok(ok) => ok,
                Err(ureq::Error::Status(_, r)) => r,
                Err(e) => return Err(format!("모델 다운로드 실패: {e}")),
            };
            let code = r.status();
            if (300..=399).contains(&code) {
                let loc = r
                    .header("Location")
                    .ok_or_else(|| "리다이렉트 위치 없음".to_string())?;
                current_url = if loc.starts_with("https://") {
                    loc.to_string()
                } else {
                    return Err("안전하지 않은 리다이렉트입니다.".to_string());
                };
                continue;
            }
            if !(200..=299).contains(&code) {
                return Err(format!("모델 다운로드 실패 (HTTP {code})"));
            }
            final_resp = Some(r);
            break;
        }
        final_resp.ok_or_else(|| "리다이렉트 횟수 초과".to_string())?
    };

    let mut bytes = Vec::new();
    resp.into_reader()
        .take((MAX_MODEL_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("모델 읽기 실패: {e}"))?;
    if bytes.len() > MAX_MODEL_BYTES {
        return Err("모델 파일 크기가 허용 한도를 초과했습니다.".to_string());
    }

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
    if !is_allowed_http_fetch_url(url) {
        return Err("허용되지 않은 URL입니다.".to_string());
    }

    let method_up = method.trim().to_ascii_uppercase();
    if !matches!(method_up.as_str(), "GET" | "POST" | "PUT" | "DELETE" | "HEAD" | "PATCH") {
        return Err("허용되지 않은 HTTP 메서드입니다.".to_string());
    }

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(60))
        .redirects(0)
        .build();

    let raw_body = if let Some(b64) = body_b64 {
        let raw = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("Request body decode failed: {e}"))?;
        if raw.len() > MAX_HTTP_REQ_BYTES {
            return Err("요청 본문이 허용 크기를 초과했습니다.".to_string());
        }
        Some(raw)
    } else {
        None
    };

    let mut current_url = url.trim().to_string();
    let resp = {
        let mut final_resp = None;
        for hop in 0..=5 {
            if !is_allowed_http_fetch_url(&current_url) {
                return Err("허용되지 않은 리다이렉트 URL입니다.".to_string());
            }
            let mut req = agent
                .request(if hop == 0 { &method_up } else { "GET" }, &current_url)
                .set("User-Agent", &format!("paipu-review-windows/{}", env!("CARGO_PKG_VERSION")));

            for (k, v) in &headers {
                let low = k.to_ascii_lowercase();
                if low == "origin" || low == "host" || low == "content-length" {
                    continue;
                }
                // Never leak Authorization headers across cross-origin redirects
                if hop > 0 && (low == "authorization" || low == "cookie") {
                    continue;
                }
                req = req.set(k, v);
            }

            let call_res = if hop == 0 {
                if let Some(ref raw) = raw_body {
                    req.send_bytes(raw)
                } else {
                    req.call()
                }
            } else {
                req.call()
            };

            let r = match call_res {
                Ok(ok) => ok,
                Err(ureq::Error::Status(_, r)) => r,
                Err(e) => return Err(format!("네트워크 요청 실패: {e}")),
            };
            let code = r.status();
            if matches!(code, 301 | 302 | 303 | 307 | 308) {
                if let Some(loc) = r.header("Location") {
                    if loc.starts_with("https://") || loc.starts_with("http://") {
                        current_url = loc.to_string();
                        continue;
                    }
                }
            }
            final_resp = Some(r);
            break;
        }
        final_resp.ok_or_else(|| "리다이렉트 횟수 초과".to_string())?
    };

    let status = resp.status();
    let mut out_headers = HashMap::new();
    for name in resp.headers_names() {
        if let Some(val) = resp.header(&name) {
            out_headers.insert(name.to_ascii_lowercase(), val.to_string());
        }
    }

    let mut body = Vec::new();
    resp.into_reader()
        .take((MAX_HTTP_RESP_BYTES + 1) as u64)
        .read_to_end(&mut body)
        .map_err(|e| format!("응답 읽기 실패: {e}"))?;
    if body.len() > MAX_HTTP_RESP_BYTES {
        return Err("응답 크기가 허용 한도를 초과했습니다.".to_string());
    }
    let out_b64 = base64::engine::general_purpose::STANDARD.encode(&body);

    Ok(NativeHttpResponse {
        status,
        headers: out_headers,
        body_b64: out_b64,
    })
}

/// Opens an external `http://` or `https://` URL directly via the OS shell API
/// (NO `cmd.exe` shell invocation, eliminating command injection surface).
pub fn open_external_url(url: &str) -> Result<(), String> {
    let Some((scheme, _host)) = extract_scheme_and_host(url) else {
        return Err("유효한 http/https URL만 열 수 있습니다.".to_string());
    };
    if scheme != "https" && scheme != "http" {
        return Err("Only http/https URLs can be opened externally".to_string());
    }
    if url.contains('"') || url.contains('\\') {
        return Err("안전하지 않은 URL 문자가 포함되어 있습니다.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut std::ffi::c_void,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }

        let to_wide = |s: &str| -> Vec<u16> {
            OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
        };
        let op = to_wide("open");
        let target = to_wide(url.trim());
        const SW_SHOWNORMAL: i32 = 1;
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if rc <= 32 {
            return Err(format!("브라우저 열기 실패 (code {rc})"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url.trim())
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(url.trim())
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }
    Ok(())
}
