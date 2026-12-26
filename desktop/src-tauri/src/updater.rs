use std::fs::File;
use std::io::{Read, Write};
use std::process::Command;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

const RELEASES_LIST_API: &str =
    "https://api.github.com/repos/Hot6Mania/paipu-review/releases?per_page=100";
const TRUSTED_DOWNLOAD_PREFIX: &str =
    "https://github.com/Hot6Mania/paipu-review/releases/download/";
const WIN_TAG_PREFIX: &str = "win-v";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopReleaseEntry {
    pub version: String,
    pub notes: String,
    pub published_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub apk_url: String, // Reuses Android update contract field name for unified UI
    pub release_notes: String,
    pub releases: Vec<DesktopReleaseEntry>,
}

fn parse_semver(raw: &str) -> Vec<u32> {
    let clean = raw
        .trim()
        .trim_start_matches("win-v")
        .trim_start_matches("win-V")
        .trim_start_matches('v')
        .trim_start_matches('V');
    let core = clean.split(['-', '+']).next().unwrap_or(clean);
    core.split('.')
        .map(|s| s.parse::<u32>().unwrap_or(0))
        .collect()
}

fn compare_semver(a_str: &str, b_str: &str) -> std::cmp::Ordering {
    let a = parse_semver(a_str);
    let b = parse_semver(b_str);
    let n = a.len().max(b.len());
    for i in 0..n {
        let av = *a.get(i).unwrap_or(&0);
        let bv = *b.get(i).unwrap_or(&0);
        if av != bv {
            return av.cmp(&bv);
        }
    }
    std::cmp::Ordering::Equal
}

fn is_newer(candidate: &str, base: &str) -> bool {
    compare_semver(candidate, base) == std::cmp::Ordering::Greater
}

pub fn check_latest_windows_release() -> Result<DesktopUpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let mut releases: Vec<Value> = Vec::new();
    for page in 1..=5 {
        let url = format!("{RELEASES_LIST_API}&page={page}");
        let resp = ureq::get(&url)
            .set("Accept", "application/vnd.github+json")
            .set("User-Agent", &format!("paipu-review-windows/{current}"))
            .call()
            .map_err(|e| format!("업데이트 확인 실패: {e}"))?;
        let chunk: Vec<Value> = resp
            .into_json()
            .map_err(|e| format!("업데이트 응답 파싱 실패: {e}"))?;
        let len = chunk.len();
        releases.extend(chunk);
        if len < 100 {
            break;
        }
    }

    let mut best_ver = String::new();
    let mut best_url = String::new();
    let mut best_notes = String::new();
    let mut collected: Vec<DesktopReleaseEntry> = Vec::new();

    for rel in &releases {
        if rel.get("draft").and_then(|v| v.as_bool()).unwrap_or(false)
            || rel.get("prerelease").and_then(|v| v.as_bool()).unwrap_or(false)
        {
            continue;
        }
        let tag = rel.get("tag_name").and_then(|v| v.as_str()).unwrap_or("");
        if !tag.starts_with(WIN_TAG_PREFIX) {
            // Also detect mirrored `paipu-review-setup-win-vX.Y.Z.exe` on Latest Android releases
            // so updates are still discovered even if win-v* releases fall past page 5.
            if let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) {
                for asset in assets {
                    let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    if let Some(rest) = name.strip_prefix("paipu-review-setup-win-v") {
                        if let Some(ver) = rest.strip_suffix(".exe") {
                            let url = asset
                                .get("browser_download_url")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            if !url.is_empty() && (best_ver.is_empty() || is_newer(ver, &best_ver)) {
                                best_ver = ver.to_string();
                                best_url = url.to_string();
                            }
                        }
                    }
                }
            }
            continue;
        }
        let ver = tag.trim_start_matches(WIN_TAG_PREFIX).to_string();
        let notes = rel
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let published_at = rel
            .get("published_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let mut exe_url = String::new();
        if let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) {
            for asset in assets {
                let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.to_ascii_lowercase().ends_with(".exe") {
                    exe_url = asset
                        .get("browser_download_url")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    break;
                }
            }
        }
        if !exe_url.is_empty() && (best_ver.is_empty() || is_newer(&ver, &best_ver) || ver == best_ver) {
            best_ver = ver.clone();
            best_url = exe_url;
            best_notes = notes.clone();
        }
        if is_newer(&ver, &current) {
            if let Some(existing) = collected.iter_mut().find(|r| r.version == ver) {
                if existing.notes.trim().is_empty() && !notes.trim().is_empty() {
                    existing.notes = notes;
                }
            } else {
                collected.push(DesktopReleaseEntry {
                    version: ver,
                    notes,
                    published_at,
                });
            }
        }
    }

    // If best_ver came only from a mirrored asset on Latest, fetch its exact win-v* release notes.
    if !best_ver.is_empty() && is_newer(&best_ver, &current) && best_notes.is_empty() {
        let tag_url = format!(
            "https://api.github.com/repos/Hot6Mania/paipu-review/releases/tags/{WIN_TAG_PREFIX}{best_ver}"
        );
        if let Ok(resp) = ureq::get(&tag_url)
            .set("Accept", "application/vnd.github+json")
            .set("User-Agent", &format!("paipu-review-windows/{current}"))
            .call()
        {
            if let Ok(rel) = resp.into_json::<Value>() {
                let notes = rel.get("body").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let published_at = rel.get("published_at").and_then(|v| v.as_str()).unwrap_or("").to_string();
                best_notes = notes.clone();
                if !collected.iter().any(|r| r.version == best_ver) {
                    collected.push(DesktopReleaseEntry {
                        version: best_ver.clone(),
                        notes,
                        published_at,
                    });
                }
            }
        }
    }

    if best_ver.is_empty() || !is_newer(&best_ver, &current) {
        return Ok(DesktopUpdateInfo {
            current_version: current.clone(),
            latest_version: if best_ver.is_empty() { current } else { best_ver },
            has_update: false,
            apk_url: String::new(),
            release_notes: String::new(),
            releases: Vec::new(),
        });
    }

    collected.retain(|r| compare_semver(&r.version, &best_ver) != std::cmp::Ordering::Greater);
    collected.sort_by(|a, b| compare_semver(&b.version, &a.version));

    Ok(DesktopUpdateInfo {
        current_version: current,
        latest_version: best_ver,
        has_update: true,
        apk_url: best_url,
        release_notes: best_notes,
        releases: collected,
    })
}

fn is_trusted_installer_url(url: &str) -> bool {
    let trimmed = url.trim();
    if !trimmed.starts_with(TRUSTED_DOWNLOAD_PREFIX)
        || trimmed.contains("..")
        || trimmed.contains('@')
        || trimmed.contains('\\')
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return false;
    }
    let path_only = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
    path_only.to_ascii_lowercase().ends_with(".exe")
}

fn is_trusted_redirect_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    let Some(rest) = trimmed.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let host = authority.split(':').next().unwrap_or("");
    crate::proxy::is_trusted_github_host(host)
}

#[cfg(target_os = "windows")]
fn sanitize_batch_path(p: &str) -> Result<String, String> {
    if p.is_empty() || p.contains('"') || p.contains('\r') || p.contains('\n') {
        return Err("안전하지 않은 파일 경로입니다.".to_string());
    }
    // Escape `%` so batch variable expansion cannot occur on unusual usernames
    Ok(p.replace('%', "%%"))
}

pub fn download_and_install_windows_update(
    app: &AppHandle,
    cb_id: &str,
    installer_url: &str,
    version: &str,
) -> Result<(), String> {
    if !is_trusted_installer_url(installer_url) {
        return Err("허용되지 않은 업데이트 URL입니다.".to_string());
    }

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(20))
        .timeout_read(std::time::Duration::from_secs(120))
        .redirects(0)
        .build();

    let mut current_url = installer_url.trim().to_string();
    let resp = {
        let mut final_resp = None;
        for _ in 0..6 {
            if !is_trusted_redirect_url(&current_url) {
                return Err("허용되지 않은 업데이트 리다이렉트 호스트입니다.".to_string());
            }
            let r = match agent
                .get(&current_url)
                .set("User-Agent", &format!("paipu-review-windows/{}", env!("CARGO_PKG_VERSION")))
                .call()
            {
                Ok(ok) => ok,
                Err(ureq::Error::Status(_, r)) => r,
                Err(e) => return Err(format!("업데이트 다운로드 실패: {e}")),
            };
            let code = r.status();
            if (300..=399).contains(&code) {
                let loc = r
                    .header("Location")
                    .ok_or_else(|| "리다이렉트 위치 없음".to_string())?;
                current_url = loc.to_string();
                continue;
            }
            if !(200..=299).contains(&code) {
                return Err(format!("업데이트 다운로드 실패 (HTTP {code})"));
            }
            final_resp = Some(r);
            break;
        }
        final_resp.ok_or_else(|| "리다이렉트 횟수 초과".to_string())?
    };

    let total_len: u64 = resp
        .header("Content-Length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    const MAX_INSTALLER_BYTES: u64 = 150 * 1024 * 1024;
    if total_len > MAX_INSTALLER_BYTES {
        return Err("설치 파일 크기가 허용 한도를 초과했습니다.".to_string());
    }

    let safe_ver: String = version
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '_' })
        .take(32)
        .collect();
    let installer_path = std::env::temp_dir().join(format!("paipu-review-setup-win-v{safe_ver}.exe"));

    let mut reader = resp.into_reader();
    let mut file = File::create(&installer_path)
        .map_err(|e| format!("임시 설치 파일 생성 실패: {e}"))?;
    let mut buf = [0u8; 65536];
    let mut downloaded: u64 = 0;
    let mut last_pct: i32 = -1;

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("다운로드 읽기 오류: {e}"))?;
        if n == 0 {
            break;
        }
        downloaded += n as u64;
        if downloaded > MAX_INSTALLER_BYTES {
            drop(file);
            let _ = std::fs::remove_file(&installer_path);
            return Err("설치 파일 크기가 허용 한도를 초과했습니다.".to_string());
        }
        file.write_all(&buf[..n])
            .map_err(|e| format!("임시 설치 파일 쓰기 오류: {e}"))?;
        if total_len > 0 {
            let pct = ((downloaded * 100) / total_len).min(100) as i32;
            if pct != last_pct {
                last_pct = pct;
                let _ = app.emit(
                    "paipu-native-progress",
                    json!({
                        "cbId": cb_id,
                        "completed": pct,
                        "total": 100,
                        "detail": format!("업데이트 다운로드 중… {pct}%"),
                    }),
                );
            }
        }
    }
    file.flush().map_err(|e| format!("파일 저장 오류: {e}"))?;
    drop(file);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let current_exe_raw = std::env::current_exe()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let inst_str = sanitize_batch_path(&installer_path.to_string_lossy())?;
        let current_exe = if current_exe_raw.is_empty() {
            String::new()
        } else {
            sanitize_batch_path(&current_exe_raw)?
        };
        let pid = std::process::id();

        // Write a temporary UTF-8 batch script instead of passing quotes via `cmd /C`,
        // because Rust's `Command::args` escapes `"` as `\"` which `cmd.exe` misparses as `\`.
        let bat_path = std::env::temp_dir().join(format!("paipu-review-update-v{safe_ver}.cmd"));
        let mut bat = String::new();
        bat.push_str("@echo off\r\n");
        bat.push_str("chcp 65001 >nul\r\n");
        bat.push_str("setlocal\r\n");
        bat.push_str(&format!("set \"TARGET_PID={pid}\"\r\n"));
        bat.push_str("set /a TRIES=0\r\n");
        bat.push_str(":wait_exit\r\n");
        bat.push_str("tasklist /FI \"PID eq %TARGET_PID%\" 2>nul | find \"%TARGET_PID%\" >nul\r\n");
        bat.push_str("if not errorlevel 1 (\r\n");
        bat.push_str("  set /a TRIES+=1\r\n");
        bat.push_str("  if %TRIES% LSS 15 (\r\n");
        bat.push_str("    ping 127.0.0.1 -n 2 >nul\r\n");
        bat.push_str("    goto wait_exit\r\n");
        bat.push_str("  )\r\n");
        bat.push_str(")\r\n");
        bat.push_str(&format!("\"{inst_str}\" /S\r\n"));
        if !current_exe.is_empty() {
            bat.push_str(&format!("if exist \"{current_exe}\" (\r\n"));
            bat.push_str(&format!("  start \"\" \"{current_exe}\"\r\n"));
            bat.push_str(")\r\n");
        }
        bat.push_str("del /f /q \"%~f0\" >nul 2>&1\r\n");

        std::fs::write(&bat_path, bat.as_bytes())
            .map_err(|e| format!("업데이트 스크립트 생성 실패: {e}"))?;

        Command::new("cmd")
            .arg("/C")
            .arg(&bat_path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("업데이트 설치 프로그램 실행 실패: {e}"))?;
        let app_clone = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(250));
            app_clone.exit(0);
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (Command::new("true"), installer_path);
        return Err("자동 설치는 Windows 환경에서만 지원됩니다.".to_string());
    }

    Ok(())
}
