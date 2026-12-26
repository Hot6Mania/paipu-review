use std::fs::File;
use std::io::{Read, Write};
use std::process::Command;

use crate::proxy::{client, github_asset_url};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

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

const MAX_INSTALLER_BYTES: u64 = 150 * 1024 * 1024;
const MAX_METADATA_BYTES: u64 = 8 * 1024 * 1024;
static UPDATE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn valid_version(v: &str) -> bool {
    v.len() <= 32
        && v.split('.').count() == 3
        && v.split('.')
            .all(|x| x.parse::<u32>().is_ok_and(|n| n.to_string() == x))
}

fn installer_name(v: &str) -> String {
    format!("paipu-review-setup-win-v{v}.exe")
}

fn installer_url(v: &str) -> String {
    format!(
        "{TRUSTED_DOWNLOAD_PREFIX}{WIN_TAG_PREFIX}{v}/{}",
        installer_name(v)
    )
}

fn metadata<T: serde::de::DeserializeOwned>(url: &str) -> Result<T, String> {
    let resp = client(false, 20)
        .get(url)
        .set("Accept", "application/vnd.github+json")
        .set(
            "User-Agent",
            &format!("paipu-review-windows/{}", env!("CARGO_PKG_VERSION")),
        )
        .call()
        .map_err(|_| "릴리스 조회 실패".to_string())?;
    if resp.status() != 200 {
        return Err("릴리스 응답 오류".into());
    }
    let mut buf = Vec::new();
    resp.into_reader()
        .take(MAX_METADATA_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|_| "릴리스 응답 읽기 실패".to_string())?;
    if buf.len() as u64 > MAX_METADATA_BYTES {
        return Err("릴리스 응답 크기 초과".into());
    }
    serde_json::from_slice(&buf).map_err(|_| "릴리스 데이터 형식 오류".into())
}

pub fn check_latest_windows_release() -> Result<DesktopUpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let mut releases: Vec<Value> = Vec::new();
    for page in 1..=5 {
        let url = format!("{RELEASES_LIST_API}&page={page}");
        let chunk: Vec<Value> = metadata(&url)?;
        let len = chunk.len();
        releases.extend(chunk);
        if len < 100 {
            break;
        }
    }

    let mut best_ver = String::new();
    let mut best_url = String::new();
    let mut best_notes = String::new();
    let mut from_mirror = false;
    let mut collected: Vec<DesktopReleaseEntry> = Vec::new();

    for rel in &releases {
        if rel.get("draft").and_then(|v| v.as_bool()).unwrap_or(false)
            || rel
                .get("prerelease")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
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
                            if valid_version(ver)
                                && (best_ver.is_empty() || is_newer(ver, &best_ver))
                            {
                                best_ver = ver.to_string();
                                // A mirror is only a hint. Install exclusively from the canonical Windows tag.
                                best_url = installer_url(ver);
                                best_notes.clear();
                                from_mirror = true;
                            }
                        }
                    }
                }
            }
            continue;
        }
        let ver = tag[WIN_TAG_PREFIX.len()..].to_string();
        if !valid_version(&ver) {
            continue;
        }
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

        if release_asset(rel, &ver).is_some()
            && (best_ver.is_empty() || is_newer(&ver, &best_ver) || ver == best_ver)
        {
            let exe_url = installer_url(&ver);
            best_ver = ver.clone();
            best_url = exe_url;
            from_mirror = false;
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
    if !best_ver.is_empty() && is_newer(&best_ver, &current) && from_mirror {
        let tag_url = format!(
            "https://api.github.com/repos/Hot6Mania/paipu-review/releases/tags/{WIN_TAG_PREFIX}{best_ver}"
        );
        let rel: Value = metadata(&tag_url)?;
        if release_asset(&rel, &best_ver).is_none() {
            return Err(
                "공식 Windows 설치 파일의 크기와 SHA-256 정보를 확인할 수 없습니다.".into(),
            );
        }
        let notes = rel["body"].as_str().unwrap_or_default().to_string();
        let published_at = rel["published_at"].as_str().unwrap_or_default().to_string();
        best_notes = notes.clone();
        if !collected.iter().any(|r| r.version == best_ver) {
            collected.push(DesktopReleaseEntry {
                version: best_ver.clone(),
                notes,
                published_at,
            });
        }
    }

    if best_ver.is_empty() || !is_newer(&best_ver, &current) {
        return Ok(DesktopUpdateInfo {
            current_version: current.clone(),
            latest_version: if best_ver.is_empty() {
                current
            } else {
                best_ver
            },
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

struct Asset {
    size: u64,
    digest: String,
}

fn release_asset(rel: &Value, version: &str) -> Option<Asset> {
    if !valid_version(version)
        || rel["tag_name"] != format!("win-v{version}")
        || rel["draft"].as_bool()?
        || rel["prerelease"].as_bool()?
    {
        return None;
    }
    let name = installer_name(version);
    let mut matches = rel["assets"]
        .as_array()?
        .iter()
        .filter(|a| a["name"] == name);
    let asset = matches.next()?;
    if matches.next().is_some()
        || asset["state"] != "uploaded"
        || asset["browser_download_url"] != installer_url(version)
    {
        return None;
    }
    let size = asset["size"].as_u64()?;
    let digest = asset["digest"].as_str()?.strip_prefix("sha256:")?;
    if !(1..=MAX_INSTALLER_BYTES).contains(&size)
        || digest.len() != 64
        || !digest.bytes().all(|v| v.is_ascii_hexdigit())
    {
        return None;
    }
    Some(Asset {
        size,
        digest: digest.to_ascii_lowercase(),
    })
}

fn verify_installer(mut input: impl Read, asset: &Asset) -> Result<(), String> {
    let mut sha = Sha256::new();
    let bytes = std::io::copy(&mut input.by_ref().take(asset.size + 1), &mut sha)
        .map_err(|_| "설치 파일 확인 실패".to_string())?;
    if bytes != asset.size || format!("{:x}", sha.finalize()) != asset.digest {
        return Err("설치 파일의 크기 또는 SHA-256 확인 실패".into());
    }
    Ok(())
}

fn download(
    asset: &Asset,
    url: &str,
    file: &mut File,
    progress: impl Fn(u64),
) -> Result<(), String> {
    let agent = client(false, 120);
    let mut next = url.to_string();
    for _ in 0..6 {
        let checked =
            github_asset_url(&next).ok_or_else(|| "허용되지 않은 다운로드 주소".to_string())?;
        let resp = agent
            .get(checked.as_str())
            .set(
                "User-Agent",
                &format!("paipu-review-windows/{}", env!("CARGO_PKG_VERSION")),
            )
            .set("Accept-Encoding", "identity")
            .call()
            .map_err(|_| "업데이트 다운로드 실패".to_string())?;
        if matches!(resp.status(), 301 | 302 | 303 | 307 | 308) {
            let location = resp
                .header("Location")
                .ok_or_else(|| "이동 주소 누락".to_string())?;
            next = checked
                .join(location)
                .map_err(|_| "이동 주소 오류".to_string())?
                .to_string();
            continue;
        }
        if resp.status() != 200
            || resp
                .header("Content-Length")
                .is_some_and(|v| v.parse::<u64>().ok() != Some(asset.size))
        {
            return Err("설치 파일 응답 또는 길이 오류".into());
        }
        let mut reader = resp.into_reader().take(asset.size + 1);
        let mut buf = [0_u8; 65536];
        let mut size = 0;
        let mut last = None;
        loop {
            let count = reader
                .read(&mut buf)
                .map_err(|_| "설치 파일을 읽지 못했습니다.".to_string())?;
            if count == 0 {
                break;
            }
            size += count as u64;
            if size > asset.size {
                return Err("설치 파일 용량 초과".into());
            }
            file.write_all(&buf[..count])
                .map_err(|_| "설치 파일 저장 실패".to_string())?;
            let pct = (size * 100 / asset.size).min(99);
            if last != Some(pct) {
                progress(pct);
                last = Some(pct);
            }
        }
        if size != asset.size {
            return Err("설치 파일 길이 불일치".into());
        }
        return file.sync_all().map_err(|_| "설치 파일 저장 실패".into());
    }
    Err("리다이렉트 횟수 초과".into())
}

fn regular_update_entry(path: &std::path::Path, directory: bool) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    }
}

fn old_setup_name(name: &str) -> bool {
    name.strip_prefix("setup-")
        .and_then(|s| s.strip_suffix(".exe"))
        .is_some_and(|s| s.len() == 12 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
}

pub fn cleanup_old_installers(app: &AppHandle) {
    let Ok(base) = app.path().app_local_data_dir() else {
        return;
    };
    let dir = base.join("updates");
    if !regular_update_entry(&dir, true) {
        return;
    }
    let Ok(files) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in files.flatten() {
        if !entry.file_name().to_str().is_some_and(old_setup_name)
            || !regular_update_entry(&entry.path(), false)
        {
            continue;
        }
        let age = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.elapsed().ok());
        if age.is_some_and(|duration| duration.as_secs() >= 86_400) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

pub fn download_and_install_windows_update(
    app: &AppHandle,
    cb_id: &str,
    requested_url: &str,
    version: &str,
) -> Result<(), String> {
    let _guard = UPDATE_LOCK
        .try_lock()
        .map_err(|_| "이미 업데이트 중입니다.".to_string())?;
    if !valid_version(version)
        || !is_newer(version, env!("CARGO_PKG_VERSION"))
        || requested_url != installer_url(version)
    {
        return Err("설치 버전 또는 주소 오류".into());
    }
    // Never accept a digest from the WebView. Missing metadata must prevent execution.
    let rel: Value = metadata(&format!(
        "https://api.github.com/repos/Hot6Mania/paipu-review/releases/tags/win-v{version}"
    ))?;
    let asset = release_asset(&rel, version)
        .ok_or_else(|| "공식 설치 파일 정보를 확인할 수 없습니다.".to_string())?;
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "앱 데이터 경로 오류".to_string())?
        .join("updates");
    std::fs::create_dir_all(&dir).map_err(|_| "업데이트 경로 생성 실패".to_string())?;
    if !regular_update_entry(&dir, true) {
        return Err("업데이트 폴더 오류".into());
    }
    let mut tmp = tempfile::Builder::new()
        .prefix("setup-")
        .rand_bytes(12)
        .suffix(".exe")
        .tempfile_in(&dir)
        .map_err(|_| "설치 파일 생성 실패".to_string())?;
    let progress = |pct| {
        let _ = app.emit("paipu-native-progress", json!({
            "cbId": cb_id, "completed": pct, "total": 100, "detail": format!("업데이트 다운로드 중… {pct}%")
        }));
    };
    download(&asset, requested_url, tmp.as_file_mut(), progress)?;
    let path = tmp.into_temp_path();
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        use std::os::windows::process::CommandExt;
        // Keep the verified file open without write/delete sharing until CreateProcess returns.
        let mut file = File::options()
            .read(true)
            .share_mode(1)
            .custom_flags(0x0020_0000)
            .open(&path)
            .map_err(|_| "설치 파일을 열 수 없습니다.".to_string())?;
        let meta = file
            .metadata()
            .map_err(|_| "설치 파일 속성 확인 실패".to_string())?;
        if !meta.is_file() || meta.file_attributes() & 0x400 != 0 {
            return Err("설치 파일 형식 오류".into());
        }
        verify_installer(&mut file, &asset)?;
        progress(100);
        // Tauri NSIS supports /R after a silent install. No shell, script, or interpolated arguments.
        Command::new(&*path)
            .args(["/S", "/R"])
            .current_dir(&dir)
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|_| "설치 프로그램 실행 실패".to_string())?;
        drop(file);
        let _ = path.keep();
        app.exit(0);
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    Err("자동 설치는 Windows 환경에서만 지원됩니다.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_recognizes_only_our_installer_names() {
        assert!(old_setup_name("setup-abcdef012345.exe"));
        for name in [
            "setup.exe",
            "setup-abcdef012345.exe.tmp",
            "setup-other.exe",
            "setup-abcdef-12345.exe",
        ] {
            assert!(!old_setup_name(name));
        }
    }

    #[test]
    fn verify_bytes_against_release_record() {
        let version = "1.2.3";
        let data = b"sample file";
        let mut release = json!({
            "tag_name": "win-v1.2.3", "draft": false, "prerelease": false,
            "assets": [{"state":"uploaded", "name":installer_name(version),
                "browser_download_url":installer_url(version), "size":data.len(),
                "digest":format!("sha256:{:x}", Sha256::digest(data))}]
        });
        let asset = release_asset(&release, version).unwrap();
        assert!(verify_installer(&data[..], &asset).is_ok());
        assert!(verify_installer(&data[..4], &asset).is_err());
        assert!(verify_installer(&b"other bytes"[..], &asset).is_err());
        assert!(release_asset(&release, "1.2.4").is_none());
        release["assets"][0]["digest"] = Value::Null;
        assert!(release_asset(&release, version).is_none());
    }
}
