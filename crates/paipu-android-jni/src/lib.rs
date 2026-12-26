//! Native Android ARM64/x86_64 JNI bridge for `paipu-review`.
//! Wraps `prism-wasm` (`PrismEngine`) and `pxr-wasm` (`PxrEngine`) with zero-overhead
//! native compilation (no WASM sandbox) and direct filesystem weight loading.
//!
//! Uses minimal raw JNI FFI (zero external `jni` crate needed!) so it compiles cleanly
//! on any Rust toolchain and links directly against Android's `libart.so` JVM environment.

use std::io::Read;
use std::os::raw::{c_int, c_void};
use std::ptr;

use prism_wasm::{
    evaluate_round as prism_eval_round, evaluate_whatif as prism_eval_whatif, PrismEngine,
    RoundEvalRequest as PrismRoundReq, WhatIfEvalRequest as PrismWhatIfReq,
};
use pxr_wasm::{
    evaluate_round as pxr_eval_round, evaluate_whatif as pxr_eval_whatif, PxrEngine,
    RoundEvalRequest as PxrRoundReq, WhatIfEvalRequest as PxrWhatIfReq,
};

// =========================================================================
// Minimal JNI ABI definitions (matches Android NDK <jni.h> 1:1)
// =========================================================================
pub type JLong = i64;
pub type JBoolean = u8;
pub type JObject = *mut c_void;
pub type JClass = JObject;
pub type JString = JObject;

#[repr(C)]
pub struct JNINativeInterface {
    _reserved: [*const c_void; 163],
    pub new_string: unsafe extern "system" fn(*mut JNIEnv, *const u16, c_int) -> JString,
    pub get_string_length: unsafe extern "system" fn(*mut JNIEnv, JString) -> c_int,
    pub get_string_chars:
        unsafe extern "system" fn(*mut JNIEnv, JString, *mut JBoolean) -> *const u16,
    pub release_string_chars: unsafe extern "system" fn(*mut JNIEnv, JString, *const u16),
    _reserved2: [*const c_void; 61],
    pub exception_check: unsafe extern "system" fn(*mut JNIEnv) -> JBoolean, // index 228
}

pub type JNIEnv = *const JNINativeInterface;

unsafe fn jstring_to_string(env: *mut JNIEnv, js: JString) -> Result<String, String> {
    const MAX: usize = 4 * 1024 * 1024;
    if env.is_null() || (*env).is_null() || js.is_null() {
        return Err("Null JNI string".into());
    }
    let funcs = &**env;
    if (funcs.exception_check)(env) != 0 {
        return Err("Pending JVM exception".into());
    }
    let len = (funcs.get_string_length)(env, js);
    if !(1..=MAX as c_int).contains(&len) {
        return Err("Invalid JNI input length".into());
    }
    let chars = (funcs.get_string_chars)(env, js, ptr::null_mut());
    if chars.is_null() {
        return Err("Cannot access JNI string".into());
    }
    // JNI UTF functions use modified UTF-8. Decode UTF-16 to preserve supplementary characters.
    let text = String::from_utf16(std::slice::from_raw_parts(chars, len as usize));
    (funcs.release_string_chars)(env, js, chars);
    let text = text.map_err(|_| "Invalid JNI string".to_string())?;
    if text.len() > MAX {
        return Err("JNI input too large".into());
    }
    Ok(text)
}

unsafe fn string_to_jstring(env: *mut JNIEnv, s: &str) -> JString {
    if env.is_null() || (*env).is_null() || ((**env).exception_check)(env) != 0 {
        return ptr::null_mut();
    }
    let units: Vec<u16> = s.encode_utf16().collect();
    let Ok(len) = c_int::try_from(units.len()) else {
        return ptr::null_mut();
    };
    ((**env).new_string)(env, units.as_ptr(), len)
}

fn ok_json(payload_json: String) -> String {
    format!(r#"{{"ok":true,"data":{payload_json}}}"#)
}

fn err_json(msg: &str) -> String {
    serde_json::json!({ "ok": false, "error": msg }).to_string()
}

// =========================================================================
// Pure-Rust core functions (unit-tested on host, called by JNI exports)
// =========================================================================

fn read_model(path: &str) -> Result<Vec<u8>, String> {
    const MAX: u64 = 256 * 1024 * 1024;
    let file = std::fs::File::open(path).map_err(|_| "Cannot open model")?;
    let metadata = file.metadata().map_err(|_| "Cannot inspect model")?;
    let len = metadata.len();
    if !metadata.is_file() || !(1..=MAX).contains(&len) {
        return Err("Invalid model size".into());
    }
    let mut data = Vec::new();
    data.try_reserve_exact(len as usize)
        .map_err(|_| "Cannot allocate model")?;
    data.resize(len as usize, 0);
    let mut reader = file.take(len + 1);
    reader
        .read_exact(&mut data)
        .map_err(|_| "Incomplete model")?;
    if reader.read(&mut [0]).map_err(|_| "Model read failed")? != 0 {
        return Err("Model changed during read".into());
    }
    Ok(data)
}

pub fn core_prism_load(model_json: &str, weights_path: &str) -> Result<Box<PrismEngine>, String> {
    if model_json.len() > 4 * 1024 * 1024 {
        return Err("model.json too large".into());
    }
    let bytes = read_model(weights_path)?;
    PrismEngine::load(model_json, &bytes).map(Box::new)
}

pub fn core_prism_eval_round(eng: &PrismEngine, req_json: &str) -> Result<String, String> {
    if req_json.len() > 4 * 1024 * 1024 {
        return Err("Round request too large".into());
    }
    let req: PrismRoundReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
    let out = prism_eval_round(eng, &req)?;
    serde_json::to_string(&out).map_err(|e| format!("Serialize: {e}"))
}

pub fn core_prism_eval_whatif(eng: &PrismEngine, req_json: &str) -> Result<String, String> {
    if req_json.len() > 4 * 1024 * 1024 {
        return Err("Round request too large".into());
    }
    let req: PrismWhatIfReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
    let out = prism_eval_whatif(eng, &req)?;
    serde_json::to_string(&out).map_err(|e| format!("Serialize: {e}"))
}

pub fn core_pxr_load(pt_path: &str) -> Result<Box<PxrEngine>, String> {
    let bytes = read_model(pt_path)?;
    PxrEngine::load_pt(&bytes).map(Box::new)
}

pub fn core_pxr_eval_round(eng: &PxrEngine, req_json: &str) -> Result<String, String> {
    if req_json.len() > 4 * 1024 * 1024 {
        return Err("Round request too large".into());
    }
    let req: PxrRoundReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
    let out = pxr_eval_round(eng, &req)?;
    serde_json::to_string(&out).map_err(|e| format!("Serialize: {e}"))
}

pub fn core_pxr_eval_whatif(eng: &PxrEngine, req_json: &str) -> Result<String, String> {
    if req_json.len() > 4 * 1024 * 1024 {
        return Err("Round request too large".into());
    }
    let req: PxrWhatIfReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
    let out = pxr_eval_whatif(eng, &req)?;
    serde_json::to_string(&out).map_err(|e| format!("Serialize: {e}"))
}

// =========================================================================
// JNI Exports for `dev.paipureview.app.NativeEngine`
// =========================================================================

#[no_mangle]
pub unsafe extern "C" fn Java_dev_paipureview_app_NativeEngine_nativePrismLoad(
    env: *mut JNIEnv,
    _cls: JClass,
    model_json: JString,
    weights_path: JString,
) -> JLong {
    let Ok(mj) = jstring_to_string(env, model_json) else {
        return 0;
    };
    let Ok(wp) = jstring_to_string(env, weights_path) else {
        return 0;
    };
    match core_prism_load(&mj, &wp) {
        Ok(b) => Box::into_raw(b) as usize as JLong,
        Err(_) => 0,
    }
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_paipureview_app_NativeEngine_nativePrismFree(
    _env: *mut JNIEnv,
    _cls: JClass,
    handle: JLong,
) {
    if handle != 0 {
        let _ = Box::from_raw(handle as usize as *mut PrismEngine);
    }
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_paipureview_app_NativeEngine_nativePrismEvalRound(
    env: *mut JNIEnv,
    _cls: JClass,
    handle: JLong,
    req_json: JString,
) -> JString {
    if handle == 0 {
        return string_to_jstring(env, &err_json("Prism handle is null"));
    }
    let eng = &*(handle as usize as *const PrismEngine);
    let resp = match jstring_to_string(env, req_json).and_then(|s| core_prism_eval_round(eng, &s)) {
        Ok(json) => ok_json(json),
        Err(e) => err_json(&e),
    };
    string_to_jstring(env, &resp)
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_paipureview_app_NativeEngine_nativePrismEvalWhatIf(
    env: *mut JNIEnv,
    _cls: JClass,
    handle: JLong,
    req_json: JString,
) -> JString {
    if handle == 0 {
        return string_to_jstring(env, &err_json("Prism handle is null"));
    }
    let eng = &*(handle as usize as *const PrismEngine);
    let resp = match jstring_to_string(env, req_json).and_then(|s| core_prism_eval_whatif(eng, &s))
    {
        Ok(json) => ok_json(json),
        Err(e) => err_json(&e),
    };
    string_to_jstring(env, &resp)
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_paipureview_app_NativeEngine_nativePxrLoadPt(
    env: *mut JNIEnv,
    _cls: JClass,
    pt_path: JString,
) -> JLong {
    let Ok(pp) = jstring_to_string(env, pt_path) else {
        return 0;
    };
    match core_pxr_load(&pp) {
        Ok(b) => Box::into_raw(b) as usize as JLong,
        Err(_) => 0,
    }
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_paipureview_app_NativeEngine_nativePxrFree(
    _env: *mut JNIEnv,
    _cls: JClass,
    handle: JLong,
) {
    if handle != 0 {
        let _ = Box::from_raw(handle as usize as *mut PxrEngine);
    }
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_paipureview_app_NativeEngine_nativePxrEvalRound(
    env: *mut JNIEnv,
    _cls: JClass,
    handle: JLong,
    req_json: JString,
) -> JString {
    if handle == 0 {
        return string_to_jstring(env, &err_json("PxR handle is null"));
    }
    let eng = &*(handle as usize as *const PxrEngine);
    let resp = match jstring_to_string(env, req_json).and_then(|s| core_pxr_eval_round(eng, &s)) {
        Ok(json) => ok_json(json),
        Err(e) => err_json(&e),
    };
    string_to_jstring(env, &resp)
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_paipureview_app_NativeEngine_nativePxrEvalWhatIf(
    env: *mut JNIEnv,
    _cls: JClass,
    handle: JLong,
    req_json: JString,
) -> JString {
    if handle == 0 {
        return string_to_jstring(env, &err_json("PxR handle is null"));
    }
    let eng = &*(handle as usize as *const PxrEngine);
    let resp = match jstring_to_string(env, req_json).and_then(|s| core_pxr_eval_whatif(eng, &s)) {
        Ok(json) => ok_json(json),
        Err(e) => err_json(&e),
    };
    string_to_jstring(env, &resp)
}

#[no_mangle]
pub extern "C" fn Java_dev_paipureview_app_NativeEngine_nativePing(
    _env: *mut JNIEnv,
    _cls: JClass,
) -> c_int {
    2026
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_missing_or_non_file_model() {
        assert!(read_model("").is_err());
        assert!(read_model(".").is_err());
    }

    #[test]
    fn checks_packaged_models_when_available() {
        for name in ["PRISM_4P_MODEL_DIR", "PRISM_3P_MODEL_DIR"] {
            if let Ok(dir) = std::env::var(name) {
                let json = std::fs::read_to_string(format!("{dir}/model.json")).unwrap();
                let engine = core_prism_load(&json, &format!("{dir}/weights.bin")).unwrap();
                assert!(core_prism_eval_whatif(
                    &engine,
                    r#"{"prefix":[],"seat":0,"east_only":false}"#
                )
                .is_err());
            }
        }
        if let Ok(pt) = std::env::var("PXR_MODEL_PATH") {
            let engine = core_pxr_load(&pt).unwrap();
            assert!(core_pxr_eval_round(
                &engine,
                r#"{"events":[],"seats":[0],"round_no":0,"east_only":false}"#
            )
            .is_err());
        }
    }
}
