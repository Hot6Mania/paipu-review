//! Native Android ARM64/x86_64 JNI bridge for `paipu-review`.
//! Wraps `prism-wasm` (`PrismEngine`) and `pxr-wasm` (`PxrEngine`) with zero-overhead
//! native compilation (no WASM sandbox) and direct filesystem weight loading.
//!
//! Uses minimal raw JNI FFI (zero external `jni` crate needed!) so it compiles cleanly
//! on any Rust toolchain and links directly against Android's `libart.so` JVM environment.

use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_int, c_void};
use std::ptr;

use prism_wasm::{
    PrismEngine, RoundEvalRequest as PrismRoundReq, WhatIfEvalRequest as PrismWhatIfReq,
    evaluate_round as prism_eval_round, evaluate_whatif as prism_eval_whatif,
};
use pxr_wasm::{
    PxrEngine, RoundEvalRequest as PxrRoundReq, WhatIfEvalRequest as PxrWhatIfReq,
    evaluate_round as pxr_eval_round, evaluate_whatif as pxr_eval_whatif,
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
    _reserved: [*const c_void; 167],
    pub new_string_utf: unsafe extern "C" fn(*mut JNIEnv, *const c_char) -> JString, // index 167
    _reserved2: [*const c_void; 1],
    pub get_string_utf_chars: unsafe extern "C" fn(*mut JNIEnv, JString, *mut JBoolean) -> *const c_char, // index 169
    pub release_string_utf_chars: unsafe extern "C" fn(*mut JNIEnv, JString, *const c_char), // index 170
}

pub type JNIEnv = *const JNINativeInterface;

unsafe fn jstring_to_string(env: *mut JNIEnv, js: JString) -> Result<String, String> {
    if env.is_null() || js.is_null() {
        return Err("Null JNI string".into());
    }
    let funcs = *env;
    let chars = ((*funcs).get_string_utf_chars)(env, js, ptr::null_mut());
    if chars.is_null() {
        return Err("GetStringUTFChars returned null".into());
    }
    let s = CStr::from_ptr(chars).to_string_lossy().into_owned();
    ((*funcs).release_string_utf_chars)(env, js, chars);
    Ok(s)
}

unsafe fn string_to_jstring(env: *mut JNIEnv, s: &str) -> JString {
    if env.is_null() {
        return ptr::null_mut();
    }
    let clean = s.replace('\0', " ");
    let cs = CString::new(clean).unwrap_or_else(|_| CString::new("").unwrap());
    let funcs = *env;
    ((*funcs).new_string_utf)(env, cs.as_ptr())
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

pub fn core_prism_load(model_json: &str, weights_path: &str) -> Result<Box<PrismEngine>, String> {
    let bytes = std::fs::read(weights_path)
        .map_err(|e| format!("Failed to read Prism weights at {weights_path}: {e}"))?;
    PrismEngine::load(model_json, &bytes).map(Box::new)
}

pub fn core_prism_eval_round(eng: &PrismEngine, req_json: &str) -> Result<String, String> {
    let req: PrismRoundReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
    let out = prism_eval_round(eng, &req)?;
    serde_json::to_string(&out).map_err(|e| format!("Serialize: {e}"))
}

pub fn core_prism_eval_whatif(eng: &PrismEngine, req_json: &str) -> Result<String, String> {
    let req: PrismWhatIfReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
    let out = prism_eval_whatif(eng, &req)?;
    serde_json::to_string(&out).map_err(|e| format!("Serialize: {e}"))
}

pub fn core_pxr_load(pt_path: &str) -> Result<Box<PxrEngine>, String> {
    let bytes = std::fs::read(pt_path)
        .map_err(|e| format!("Failed to read PxR weights at {pt_path}: {e}"))?;
    PxrEngine::load_pt(&bytes).map(Box::new)
}

pub fn core_pxr_eval_round(eng: &PxrEngine, req_json: &str) -> Result<String, String> {
    let req: PxrRoundReq = serde_json::from_str(req_json).map_err(|e| format!("JSON: {e}"))?;
    let out = pxr_eval_round(eng, &req)?;
    serde_json::to_string(&out).map_err(|e| format!("Serialize: {e}"))
}

pub fn core_pxr_eval_whatif(eng: &PxrEngine, req_json: &str) -> Result<String, String> {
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
    let resp = match jstring_to_string(env, req_json).and_then(|s| core_prism_eval_whatif(eng, &s)) {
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
