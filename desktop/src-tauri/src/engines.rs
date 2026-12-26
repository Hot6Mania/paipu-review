use std::fs::{self, OpenOptions};
use std::io::Write;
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
    pub fn get_or_load_mikiri(&self, model_id: &str, path: &str) -> Result<Arc<MikiriModel>, String> {
        {
            let guard = self.mikiri.lock().map_err(|_| "Engine cache lock poisoned".to_string())?;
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
    let trimmed = model_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("Invalid model id".to_string());
    }
    let safe: String = trimmed
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe.is_empty() || safe.starts_with('.') || safe.contains("..") {
        return Err("Invalid model id".to_string());
    }
    let dir = models_dir(app)?;
    let path = dir.join(format!("{safe}.bin"));
    if path.parent() != Some(dir.as_path()) {
        return Err("Invalid model path".to_string());
    }
    Ok(path)
}

pub fn has_model_with_size(app: &AppHandle, model_id: &str, expected_size: u64) -> bool {
    let Ok(p) = model_file_path(app, model_id) else {
        return false;
    };
    match fs::metadata(p) {
        Ok(meta) => meta.is_file() && expected_size > 64 && meta.len() == expected_size,
        Err(_) => false,
    }
}

pub fn write_model_chunk(
    app: &AppHandle,
    cache: &EngineCache,
    model_id: &str,
    base64_chunk: &str,
    append: bool,
) -> Result<(), String> {
    if !append {
        cache.evict(model_id);
    }
    let p = model_file_path(app, model_id)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_chunk)
        .map_err(|e| format!("Base64 decode failed: {e}"))?;
    let mut f = OpenOptions::new()
        .create(true)
        .write(true)
        .append(append)
        .truncate(!append)
        .open(&p)
        .map_err(|e| format!("Failed to open model file: {e}"))?;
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
    let bytes = fs::read(&path).map_err(|e| format!("모델 파일 읽기 실패 ({}): {e}", path.display()))?;
    let label = if engine == "pxr" { "PxR 7M" } else { "Epsilon-Prism" };
    let rounds_val: Vec<Value> =
        serde_json::from_str(rounds_json).map_err(|e| format!("Invalid rounds JSON: {e}"))?;
    let total = rounds_val.len().max(1);
    let threads = logical_cores().clamp(2, 16).min(total);

    emit_progress(app, cb_id, 0, total, format!("{label} 네이티브 {threads}T · 모델 로드 중…"));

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
    let bytes = fs::read(&path).map_err(|e| format!("모델 파일 읽기 실패: {e}"))?;
    if engine == "pxr" {
        let eng = PxrEngine::load_pt(&bytes)?;
        let req: PxrWhatIfReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
        let out = pxr_eval_whatif(&eng, &req)?;
        serde_json::to_value(out).map_err(|e| format!("Serialize: {e}"))
    } else {
        let eng = PrismEngine::load(model_json, &bytes)?;
        let req: PrismWhatIfReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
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
    let isa = active_isa();

    let model = match cache.get_or_load_mikiri(model_id, &path_str) {
        Ok(m) => m,
        Err(e) => {
            delete_model_file(app, cache, model_id);
            return Err(e);
        }
    };

    let round_strs: Vec<String> = rounds_events
        .iter()
        .map(|v| serde_json::to_string(v).unwrap_or_else(|_| "[]".to_string()))
        .collect();

    let mut tasks: Vec<(usize, i32)> = Vec::with_capacity(round_strs.len() * seats.len());
    for r_idx in 0..round_strs.len() {
        for &seat in &seats {
            tasks.push((r_idx, seat));
        }
    }

    let total = tasks.len().max(1);
    // Use physical-core-friendly concurrency for AVX2/AVX-512 vector units (avoid SMT contention)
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
