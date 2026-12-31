use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use prism_wasm::{
    evaluate_round as prism_eval_round, evaluate_whatif as prism_eval_whatif, PrismEngine,
    RoundEvalRequest as PrismRoundReq, WhatIfEvalRequest as PrismWhatIfReq,
};
use pxr_wasm::{
    evaluate_round as pxr_eval_round, evaluate_whatif as pxr_eval_whatif, PxrEngine,
    RoundEvalRequest as PxrRoundReq, WhatIfEvalRequest as PxrWhatIfReq,
};
use rayon::prelude::*;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::mikiri_ffi::{active_isa, MikiriModel};

const MAX_MODEL: u64 = 256 * 1024 * 1024;
const MAX_REVIEW: usize = 15 * 1024 * 1024;
const MAX_CHUNK: usize = 768 * 1024;
static MODEL_WRITE: Mutex<()> = Mutex::new(());

fn read_model(path: &std::path::Path) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).map_err(|_| "모델 파일 열기 실패")?;
    let meta = file.metadata().map_err(|_| "모델 속성 확인 실패")?;
    if !meta.is_file() || !(1..=MAX_MODEL).contains(&meta.len()) {
        return Err("모델 크기 오류".into());
    }
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(meta.len() as usize)
        .map_err(|_| "모델 메모리 부족")?;
    file.take(MAX_MODEL + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "모델 읽기 실패")?;
    if bytes.len() as u64 != meta.len() {
        return Err("모델 길이 변경".into());
    }
    Ok(bytes)
}

fn validate_miai(bot: &str, seats: &[i32], top_k: i32) -> Result<(), String> {
    if !matches!(bot, "A" | "B" | "C" | "H")
        || !(1..=64).contains(&top_k)
        || !(1..=4).contains(&seats.len())
        || seats
            .iter()
            .enumerate()
            .any(|(i, seat)| !(0..4).contains(seat) || seats[..i].contains(seat))
    {
        return Err("좌석, 봇 또는 후보 개수 오류".into());
    }
    Ok(())
}

pub struct EngineCache {
    mikiri: Mutex<Option<(String, Arc<MikiriModel>)>>,
}

impl Default for EngineCache {
    fn default() -> Self {
        Self {
            mikiri: Mutex::new(None),
        }
    }
}

impl EngineCache {
    pub fn get_or_load_mikiri(
        &self,
        model_id: &str,
        path: &str,
    ) -> Result<Arc<MikiriModel>, String> {
        {
            let guard = self
                .mikiri
                .lock()
                .map_err(|_| "Engine cache lock poisoned".to_string())?;
            if let Some((cached_id, cached)) = guard.as_ref() {
                if cached_id == model_id {
                    return Ok(Arc::clone(cached));
                }
            }
        }
        let loaded = Arc::new(MikiriModel::load_file(path)?);
        if let Ok(mut guard) = self.mikiri.lock() {
            *guard = Some((model_id.to_string(), Arc::clone(&loaded)));
        }
        Ok(loaded)
    }

    pub fn evict(&self, model_id: &str) {
        if let Ok(mut guard) = self.mikiri.lock() {
            if let Some((cached_id, _)) = guard.as_ref() {
                if cached_id == model_id {
                    *guard = None;
                }
            }
        }
    }
}

pub fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("Failed to resolve local data dir: {e}"))?;
    let dir = base.join("models");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create models dir: {e}"))?;
    Ok(dir)
}

pub fn model_file_path(app: &AppHandle, model_id: &str) -> Result<PathBuf, String> {
    let safe = model_id;
    let stem = safe
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if safe.is_empty()
        || safe.len() > 128
        || safe.starts_with('.')
        || safe.contains("..")
        || !safe
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        || matches!(stem.as_str(), "CON" | "NUL" | "PRN" | "AUX")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit())
    {
        return Err("Invalid model id".to_string());
    }
    let dir = models_dir(app)?;
    let path = dir.join(format!("{safe}.bin"));
    if path.parent() != Some(dir.as_path()) {
        return Err("Invalid model path".to_string());
    }
    Ok(path)
}

fn model_matches(path: &std::path::Path, size: u64, digest: &str) -> bool {
    use sha2::{Digest, Sha256};
    if !(65..=MAX_MODEL).contains(&size) || digest.len() != 64 {
        return false;
    }
    let mut options = fs::File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000).share_mode(1);
    }
    #[cfg(unix)]
    {
        if fs::symlink_metadata(path).map_or(true, |m| m.file_type().is_symlink()) {
            return false;
        }
    }
    let Ok(file) = options.open(path) else {
        return false;
    };
    let Ok(meta) = file.metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    if !meta.is_file() || meta.len() != size {
        return false;
    }
    let mut hash = Sha256::new();
    std::io::copy(&mut file.take(size + 1), &mut hash).ok() == Some(size)
        && format!("{:x}", hash.finalize()) == digest
}

pub fn has_verified_model(app: &AppHandle, model_id: &str, size: u64, digest: &str) -> bool {
    let Ok(_guard) = MODEL_WRITE.lock() else {
        return false;
    };
    model_file_path(app, model_id).is_ok_and(|path| model_matches(&path, size, digest))
}

#[cfg(test)]
#[test]
fn rejects_changed_model_of_same_size() {
    use sha2::{Digest, Sha256};
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("fixture.bin");
    let bytes = [17u8; 128];
    let expected = format!("{:x}", Sha256::digest(bytes));
    fs::write(&path, bytes).unwrap();
    assert!(model_matches(&path, 128, &expected));
    assert!(!model_matches(&path, 127, &expected));
    fs::write(&path, [18u8; 128]).unwrap();
    assert!(!model_matches(&path, 128, &expected));
}

pub fn write_model_chunk(
    app: &AppHandle,
    cache: &EngineCache,
    model_id: &str,
    base64_chunk: &str,
    append: bool,
) -> Result<(), String> {
    if base64_chunk.is_empty() || base64_chunk.len() > MAX_CHUNK.div_ceil(3) * 4 {
        return Err("모델 청크 크기 오류".into());
    }
    let _guard = MODEL_WRITE.lock().map_err(|_| "모델 잠금 오류")?;
    cache.evict(model_id);
    let p = model_file_path(app, model_id)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_chunk)
        .map_err(|e| format!("Base64 decode failed: {e}"))?;
    let mut f = OpenOptions::new()
        .create(!append)
        .write(true)
        .append(append)
        .truncate(!append)
        .open(&p)
        .map_err(|e| format!("Failed to open model file: {e}"))?;
    let size = f.metadata().map_err(|_| "모델 크기 확인 실패")?.len();
    if bytes.len() > MAX_CHUNK || size > MAX_MODEL - bytes.len() as u64 {
        return Err("모델 총 크기 초과".into());
    }
    f.write_all(&bytes)
        .map_err(|e| format!("Failed to write model chunk: {e}"))?;
    Ok(())
}

pub fn delete_model_file(app: &AppHandle, cache: &EngineCache, model_id: &str) {
    cache.evict(model_id);
    if let Ok(p) = model_file_path(app, model_id) {
        let _ = fs::remove_file(p);
    }
}

fn logical_cores() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
}

fn emit_progress(app: &AppHandle, cb_id: &str, completed: usize, total: usize, detail: String) {
    let _ = app.emit(
        "paipu-native-progress",
        json!({
            "cbId": cb_id,
            "completed": completed,
            "total": total,
            "detail": detail,
        }),
    );
}

/// Multi-threaded native Prism / PxR review across rounds using `rayon`.
pub fn run_native_rust_review(
    app: &AppHandle,
    cb_id: &str,
    engine: &str,
    model_id: &str,
    model_json: &str,
    rounds_json: &str,
) -> Result<Value, String> {
    let path = model_file_path(app, model_id)?;
    if !matches!(engine, "pxr" | "prism")
        || model_json.len() > 4 * 1024 * 1024
        || rounds_json.len() > MAX_REVIEW
    {
        return Err("복기 요청 오류".into());
    }
    let label = if engine == "pxr" {
        "PxR 7M"
    } else {
        "Epsilon-Prism"
    };
    let rounds_val: Vec<Value> =
        serde_json::from_str(rounds_json).map_err(|e| format!("Invalid rounds JSON: {e}"))?;
    if !(1..=64).contains(&rounds_val.len()) {
        return Err("복기 국 수 오류".into());
    }
    let bytes = read_model(&path)?;
    let total = rounds_val.len();
    let threads = logical_cores().clamp(2, 16).min(total);

    emit_progress(
        app,
        cb_id,
        0,
        total,
        format!("{label} 네이티브 {threads}T · 모델 로드 중…"),
    );

    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .build()
        .map_err(|e| format!("ThreadPool error: {e}"))?;
    let done = AtomicUsize::new(0);

    if engine == "pxr" {
        let eng = PxrEngine::load_pt(&bytes)?;
        let reqs: Vec<PxrRoundReq> = rounds_val
            .into_iter()
            .map(serde_json::from_value)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("PxR round req parse: {e}"))?;

        let results: Result<Vec<Value>, String> = pool.install(|| {
            reqs.par_iter()
                .map(|req| {
                    let decs = pxr_eval_round(&eng, req)?;
                    let c = done.fetch_add(1, Ordering::Relaxed) + 1;
                    emit_progress(
                        app,
                        cb_id,
                        c,
                        total,
                        format!("{label} 네이티브 {threads}T · {c}/{total}국 완료"),
                    );
                    serde_json::to_value(decs).map_err(|e| format!("Serialize: {e}"))
                })
                .collect()
        });
        Ok(json!({ "ok": true, "threads": threads, "rounds": results? }))
    } else {
        let eng = PrismEngine::load(model_json, &bytes)?;
        let reqs: Vec<PrismRoundReq> = rounds_val
            .into_iter()
            .map(serde_json::from_value)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Prism round req parse: {e}"))?;

        let results: Result<Vec<Value>, String> = pool.install(|| {
            reqs.par_iter()
                .map(|req| {
                    let decs = prism_eval_round(&eng, req)?;
                    let c = done.fetch_add(1, Ordering::Relaxed) + 1;
                    emit_progress(
                        app,
                        cb_id,
                        c,
                        total,
                        format!("{label} 네이티브 {threads}T · {c}/{total}국 완료"),
                    );
                    serde_json::to_value(decs).map_err(|e| format!("Serialize: {e}"))
                })
                .collect()
        });
        Ok(json!({ "ok": true, "threads": threads, "rounds": results? }))
    }
}

pub fn run_native_rust_whatif(
    app: &AppHandle,
    engine: &str,
    model_id: &str,
    model_json: &str,
    req_json: &str,
) -> Result<Value, String> {
    let path = model_file_path(app, model_id)?;
    if !matches!(engine, "pxr" | "prism")
        || model_json.len() > 4 * 1024 * 1024
        || req_json.len() > MAX_REVIEW
    {
        return Err("복기 요청 오류".into());
    }
    let bytes = read_model(&path)?;
    if engine == "pxr" {
        let eng = PxrEngine::load_pt(&bytes)?;
        let req: PxrWhatIfReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
        let out = pxr_eval_whatif(&eng, &req)?;
        serde_json::to_value(out).map_err(|e| format!("Serialize: {e}"))
    } else {
        let eng = PrismEngine::load(model_json, &bytes)?;
        let req: PrismWhatIfReq =
            serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
        let out = prism_eval_whatif(&eng, &req)?;
        serde_json::to_value(out).map_err(|e| format!("Serialize: {e}"))
    }
}

/// Multi-threaded native Miai (Mikiri AVX-512 / AVX2 / NEON) review with round-level batching.
pub fn run_native_miai_review(
    app: &AppHandle,
    cache: &EngineCache,
    cb_id: &str,
    model_id: &str,
    bot: &str,
    east_only: bool,
    top_k: i32,
    seats: Vec<i32>,
    rounds_events: Vec<Value>,
) -> Result<Value, String> {
    let path = model_file_path(app, model_id)?;
    let path_str = path.to_string_lossy().into_owned();
    validate_miai(bot, &seats, top_k)?;
    if !(1..=64).contains(&rounds_events.len()) {
        return Err("복기 국 수 오류".into());
    }
    let mut total_events = 0;
    let mut total_bytes = 0;
    let mut round_strs = Vec::with_capacity(rounds_events.len());
    for r in rounds_events {
        let n = r.as_array().ok_or("국 형식 오류")?.len();
        if !(1..=1200).contains(&n) {
            return Err("국별 이벤트 수 오류".into());
        }
        total_events += n;
        let serialized = serde_json::to_string(&r).map_err(|_| "이벤트 직렬화 실패")?;
        total_bytes += serialized.len();
        if total_events > 50_000 || total_bytes > MAX_REVIEW {
            return Err("복기 요청 크기 초과".into());
        }
        round_strs.push(serialized);
    }
    let isa = active_isa();

    let model = match cache.get_or_load_mikiri(model_id, &path_str) {
        Ok(m) => m,
        Err(e) => {
            delete_model_file(app, cache, model_id);
            return Err(e);
        }
    };

    let mut tasks: Vec<(usize, i32)> = Vec::with_capacity(round_strs.len() * seats.len());
    for r_idx in 0..round_strs.len() {
        for &seat in &seats {
            tasks.push((r_idx, seat));
        }
    }

    let total = tasks.len().max(1);
    // ARM64 (Apple Silicon / Neoverse) cores have no SMT, so use physical core count directly.
    // On x86_64, use half of logical cores to avoid AVX2/AVX-512 SMT vector-unit contention.
    #[cfg(target_arch = "aarch64")]
    let phys_est = logical_cores().max(2);
    #[cfg(not(target_arch = "aarch64"))]
    let phys_est = (logical_cores() / 2).max(2);
    let threads = phys_est.clamp(2, 12).min(total);
    let done = AtomicUsize::new(0);

    emit_progress(
        app,
        cb_id,
        0,
        total,
        format!("Miai {bot} · {isa} {threads}T · 0/{total} 분석 시작…"),
    );

    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .build()
        .map_err(|e| format!("ThreadPool error: {e}"))?;

    let bot_owned = bot.to_string();
    let run_res: Result<(), String> = pool.install(|| {
        tasks.par_iter().try_for_each(|&(r_idx, seat)| {
            let steps_raw = model.eval_round_batch(
                seat,
                east_only,
                &bot_owned,
                top_k,
                true,
                true,
                &round_strs[r_idx],
            )?;
            let steps_val: Value =
                serde_json::from_str(&steps_raw).map_err(|e| format!("Parse step JSON: {e}"))?;
            let _ = app.emit(
                "paipu-native-chunk",
                json!({
                    "cbId": cb_id,
                    "roundIdx": r_idx,
                    "seat": seat,
                    "steps": steps_val,
                }),
            );
            let c = done.fetch_add(1, Ordering::Relaxed) + 1;
            emit_progress(
                app,
                cb_id,
                c,
                total,
                format!("Miai {bot_owned} · {isa} {threads}T · {c}/{total} 완료"),
            );
            Ok(())
        })
    });
    run_res?;

    Ok(json!({
        "ok": true,
        "threads": threads,
        "isa": isa,
    }))
}

pub fn run_native_miai_whatif(
    app: &AppHandle,
    cache: &EngineCache,
    model_id: &str,
    seat: i32,
    east_only: bool,
    bot: &str,
    top_k: i32,
    events_json: &str,
) -> Result<Value, String> {
    validate_miai(bot, &[seat], top_k)?;
    if events_json.len() > MAX_REVIEW {
        return Err("복기 요청 크기 초과".into());
    }
    let path = model_file_path(app, model_id)?;
    let path_str = path.to_string_lossy().into_owned();
    let model = match cache.get_or_load_mikiri(model_id, &path_str) {
        Ok(m) => m,
        Err(e) => {
            delete_model_file(app, cache, model_id);
            return Err(e);
        }
    };
    let raw = model.eval_whatif(seat, east_only, bot, top_k, true, events_json)?;
    serde_json::from_str(&raw).map_err(|e| format!("Parse What-If JSON: {e}"))
}

#[cfg(test)]
mod engine_model_tests {
    use super::*;

    fn sample_round_events(players: usize) -> Value {
        let mut hands = vec![vec!["?"; 13]; players];
        hands[0] = "1m 9m 1p 2p 3p 4p 5p 6p 7s 8s 9s E E"
            .split_whitespace()
            .collect();
        json!([
            {
                "type": "start_kyoku",
                "bakaze": "E",
                "kyoku": 1,
                "honba": 0,
                "kyotaku": 0,
                "oya": 0,
                "scores": vec![if players == 4 { 25000 } else { 35000 }; players],
                "dora_marker": "1p",
                "tehais": hands
            },
            {"type": "tsumo", "actor": 0, "pai": "5s"},
            {"type": "dahai", "actor": 0, "pai": "1m", "tsumogiri": false},
            {"type": "end_kyoku"}
        ])
    }

    #[test]
    fn verifies_native_pxr_and_prism_models_when_present() {
        let Ok(dir) = std::env::var("PAIPU_NATIVE_TEST_MODELS") else {
            return;
        };
        let root = std::path::Path::new(&dir);

        let pxr_path = root.join("pxr_7M_v1.2.pt");
        if pxr_path.exists() {
            let bytes = read_model(&pxr_path).unwrap();
            let eng = PxrEngine::load_pt(&bytes).unwrap();
            let req: PxrRoundReq = serde_json::from_value(json!({
                "events": sample_round_events(4),
                "seats": [0],
                "east_only": false,
                "round_no": 0
            }))
            .unwrap();
            let decs = pxr_eval_round(&eng, &req).unwrap();
            assert!(!decs.is_empty(), "PxR must produce at least one decision");
            let val = serde_json::to_value(&decs[0]).unwrap();
            let best = val["best"].as_str().unwrap_or("");
            let prob = val["prob"].as_f64().unwrap_or(f64::NAN);
            assert!(!best.is_empty(), "PxR best action must be non-empty");
            assert!(prob.is_finite(), "PxR prob must be finite");
            println!(
                "PxR 7M native inference OK (best={best}, prob={prob:.4}, arch={})",
                std::env::consts::ARCH
            );
        }

        for (sub, players) in [("prism-4p", 4usize), ("prism-3p", 3usize)] {
            let mj_path = root.join(sub).join("model.json");
            let w_path = root.join(sub).join("weights.bin");
            if mj_path.exists() && w_path.exists() {
                let mj = fs::read_to_string(&mj_path).unwrap();
                let wb = read_model(&w_path).unwrap();
                let eng = PrismEngine::load(&mj, &wb).unwrap();
                let req: PrismRoundReq = serde_json::from_value(json!({
                    "events": sample_round_events(players),
                    "seats": [0],
                    "east_only": false,
                    "round_no": 0
                }))
                .unwrap();
                let decs = prism_eval_round(&eng, &req).unwrap();
                assert!(!decs.is_empty(), "{sub} must produce at least one decision");
                let val = serde_json::to_value(&decs[0]).unwrap();
                let best = val["best"].as_str().unwrap_or("");
                let best_ev = val["best_ev"].as_f64().unwrap_or(f64::NAN);
                assert!(!best.is_empty(), "{sub} best action must be non-empty");
                assert!(best_ev.is_finite(), "{sub} best_ev must be finite");
                println!(
                    "{sub} native inference OK (best={best}, best_ev={best_ev:.4}, arch={})",
                    std::env::consts::ARCH
                );
            }
        }
    }
}
