use std::collections::HashMap;
use std::io::{self, Read};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::time::Duration;
use url::{Host, Url};

use base64::Engine as _;
use serde::Serialize;

const MAX_MODEL_BYTES: usize = 256 * 1024 * 1024; // 256 MB cap
const MAX_HTTP_REQ_BYTES: usize = 32 * 1024 * 1024; // 32 MB cap
const MAX_HTTP_RESP_BYTES: usize = 64 * 1024 * 1024; // 64 MB cap

pub fn desktop_user_agent() -> String {
    let os = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "windows"
    };
    format!("paipu-review-{os}/{}", env!("CARGO_PKG_VERSION"))
}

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
    (
        "vision-yolo26n",
        "https://raw.githubusercontent.com/nikmomo/Mahjong-YOLO/main/models/nano/mahjong-yolo26n.onnx",
        "mahjong-yolo26n.onnx",
    ),
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body_b64: String,
}

fn parse_web_url(raw: &str) -> Option<Url> {
    if raw.is_empty()
        || raw.len() > 4096
        || raw.contains(['\\', '"'])
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
        || !raw
            .split_once("://")?
            .1
            .split(['/', '?', '#'])
            .next()
            .is_some_and(|s| !s.is_empty() && !s.contains('@'))
    {
        return None;
    }
    let u = Url::parse(raw).ok()?;
    (matches!(u.scheme(), "https" | "http")
        && u.has_host()
        && u.username().is_empty()
        && u.password().is_none())
    .then_some(u)
}

pub fn github_asset_url(raw: &str) -> Option<Url> {
    let u = parse_web_url(raw)?;
    (u.scheme() == "https"
        && u.port().is_none()
        && u.fragment().is_none()
        && matches!(
            u.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "github-releases.githubusercontent.com"
                    | "raw.githubusercontent.com"
            )
        ))
    .then_some(u)
}

// Conservative policy for a public converter. Do not treat every non-RFC1918 address as public.
fn public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !(v.is_private()
                || v.is_link_local()
                || v.is_loopback()
                || v.is_documentation()
                || a == 0
                || a >= 224
                || (a == 100 && (64..=127).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 192 && b == 88 && c == 99)
                || (a == 198 && (b == 18 || b == 19)))
        }
        IpAddr::V6(v) => {
            let p = v.segments();
            (p[0] & 0xe000) == 0x2000
                && !(p[0] == 0x2001 && (p[1] <= 0x01ff || p[1] == 0x0db8))
                && p[0] != 0x2002
                && (p[0] & 0xfff0) != 0x3ff0
        }
    }
}

fn relay_url(raw: &str, allow_dev: bool) -> Option<(Url, bool)> {
    let u = parse_web_url(raw)?;
    if u.fragment().is_some() {
        return None;
    }
    let local = matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if local {
        if !allow_dev {
            return None;
        }
    } else {
        if u.scheme() != "https" {
            return None;
        }
        match u.host()? {
            Host::Domain(d)
                if !d.trim_end_matches('.').contains('.')
                    || d.trim_end_matches('.').ends_with(".internal")
                    || d.trim_end_matches('.').ends_with(".local")
                    || d.trim_end_matches('.').ends_with(".localhost") =>
            {
                return None
            }
            Host::Ipv4(ip) if !public_address(ip.into()) => return None,
            Host::Ipv6(ip) if !public_address(ip.into()) => return None,
            _ => {}
        }
    }
    Some((u, local))
}

fn allowed_route(url: &Url, method: &str) -> bool {
    let Some((_, route)) = url.path().rsplit_once("/api/") else {
        return false;
    };
    match route {
        "convert" | "feedback" | "auth/exchange" | "auth/logout" | "auth/logout-all" => {
            method == "POST"
        }
        "auth/link/github" | "auth/link/discord" => matches!(method, "POST" | "DELETE"),
        "health" | "convert/status" | "model-proxy" | "auth/me" | "auth/providers" => {
            method == "GET"
        }
        "sync/state" => matches!(method, "GET" | "PUT"),
        r if r
            .strip_prefix("sync/reviews/")
            .is_some_and(|id| !id.is_empty() && !id.contains('/')) =>
        {
            matches!(method, "GET" | "PUT" | "DELETE")
        }
        _ => false,
    }
}

fn filtered_addresses(addresses: Vec<SocketAddr>, local: bool) -> io::Result<Vec<SocketAddr>> {
    if addresses.is_empty()
        || !addresses.iter().all(|addr| {
            if local {
                addr.ip().is_loopback()
            } else {
                public_address(addr.ip())
            }
        })
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "disallowed destination",
        ));
    }
    Ok(addresses)
}

/// Pass only verified addresses to ureq. The connection uses the same DNS result and original TLS name.
pub fn client(local: bool, timeout: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(timeout))
        .timeout(Duration::from_secs(timeout + 30))
        .resolver(move |addr: &str| filtered_addresses(addr.to_socket_addrs()?.collect(), local))
        .redirects(0)
        .build()
}

// Model Vault checks the catalog digest before persisting. Native storage uses the resulting model id.
pub fn download_official_model_bytes(model_id: &str) -> Result<Vec<u8>, String> {
    let (_, initial_url, _) = ALLOWED_MODELS
        .iter()
        .find(|(id, _, _)| *id == model_id)
        .ok_or_else(|| format!("Unknown model id: {model_id}"))?;

    let agent = client(false, 120);
    let mut current_url = (*initial_url).to_string();
    let resp = {
        let mut final_resp = None;
        for _ in 0..6 {
            let checked = github_asset_url(&current_url)
                .ok_or_else(|| "허용되지 않은 다운로드 URL입니다.".to_string())?;
            let r = match agent
                .get(checked.as_str())
                .set("User-Agent", &desktop_user_agent())
                .set("Accept", "application/octet-stream,*/*")
                .call()
            {
                Ok(ok) => ok,
                Err(ureq::Error::Status(_, r)) => r,
                Err(_) => return Err("모델 다운로드 실패".into()),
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
            if code != 200 {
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

    Ok(bytes)
}

/// CORS-free native HTTP relay for `paipu-converter` (paipu convert + OAuth exchange + cloud sync).
pub fn native_http_fetch(
    url: &str,
    method: &str,
    headers: HashMap<String, String>,
    body_b64: Option<String>,
) -> Result<NativeHttpResponse, String> {
    let (target, local) = relay_url(url, cfg!(debug_assertions))
        .ok_or_else(|| "허용되지 않은 URL입니다.".to_string())?;
    let method_up = method.to_ascii_uppercase();
    if !allowed_route(&target, &method_up) || headers.len() > 12 {
        return Err("허용되지 않은 HTTP 요청입니다.".into());
    }
    let agent = client(local, 60);
    let raw_body = if let Some(b64) = body_b64 {
        if b64.len() > MAX_HTTP_REQ_BYTES.div_ceil(3) * 4 || method_up == "GET" {
            return Err("허용되지 않은 요청 본문입니다.".into());
        }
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

    let mut req = agent
        .request(&method_up, target.as_str())
        .set("User-Agent", &desktop_user_agent());
    let mut seen = std::collections::HashSet::new();
    for (key, value) in headers {
        let key = key.to_ascii_lowercase();
        if !matches!(
            key.as_str(),
            "accept" | "content-type" | "content-encoding" | "authorization" | "x-paipu-visitor"
        ) || !seen.insert(key.clone())
            || value.len() > 8192
            || !value.bytes().all(|b| (32..=126).contains(&b))
        {
            return Err("허용되지 않은 HTTP 헤더입니다.".into());
        }
        req = req.set(&key, &value);
    }
    let result = if let Some(raw) = raw_body {
        req.send_bytes(&raw)
    } else {
        req.call()
    };
    let resp = match result {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(_) => return Err("네트워크 요청 실패".into()),
    };
    if (300..400).contains(&resp.status()) {
        return Err("API 서버의 최종 주소를 설정해 주세요.".into());
    }
    let status = resp.status();
    let mut out_headers = HashMap::new();
    for name in resp.headers_names() {
        if !matches!(
            name.to_ascii_lowercase().as_str(),
            "content-type" | "x-paipu-visitor" | "retry-after" | "cache-control"
        ) {
            continue;
        }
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
    let parsed =
        parse_web_url(url).ok_or_else(|| "유효한 http/https URL만 열 수 있습니다.".to_string())?;
    let url = parsed.as_str();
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
            OsStr::new(s)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relay_policy() {
        let (api, _) = relay_url("https://converter.example.org/v1/api/sync/state", false).unwrap();
        assert!(allowed_route(&api, "PUT"));
        assert!(!allowed_route(&api, "POST"));
        let (fb, _) = relay_url("https://converter.example.org/api/feedback", false).unwrap();
        assert!(allowed_route(&fb, "POST"));
        assert!(!allowed_route(&fb, "GET"));
        assert!(relay_url("http://[::1]:5173/api/health", true).unwrap().1);
        assert!(relay_url("http://localhost/api/health", false).is_none());
        assert!(relay_url("https://192.168.1.1/api/health", false).is_none());
        assert!(github_asset_url("https://release-assets.githubusercontent.com/a").is_some());
        assert!(github_asset_url("https://example.org/a").is_none());
    }
    #[test]
    fn every_dns_result_must_match_the_policy() {
        let local: SocketAddr = "127.0.0.1:443".parse().unwrap();
        let public: SocketAddr = "1.1.1.1:443".parse().unwrap();
        assert!(filtered_addresses(vec![local], true).is_ok());
        assert!(filtered_addresses(vec![local, public], false).is_err());
        assert!(filtered_addresses(vec![public], false).is_ok());
        assert!(filtered_addresses(vec![], false).is_err());
    }
}
