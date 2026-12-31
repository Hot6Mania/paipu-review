use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_void};

extern "C" {
    fn mikiri_desktop_active_isa() -> *const c_char;
    fn mikiri_desktop_load_file(path: *const c_char, out_err: *mut *mut c_char) -> *mut c_void;
    fn mikiri_desktop_free_model(handle: *mut c_void);
    fn mikiri_desktop_eval_round_batch(
        handle: *const c_void,
        seat: i32,
        east_only: i32,
        bot: *const c_char,
        top_k: i32,
        with_outcome: i32,
        mask_private: i32,
        events_json: *const c_char,
        out_err: *mut *mut c_char,
    ) -> *mut c_char;
    fn mikiri_desktop_eval_whatif(
        handle: *const c_void,
        seat: i32,
        east_only: i32,
        bot: *const c_char,
        top_k: i32,
        mask_private: i32,
        events_json: *const c_char,
        out_err: *mut *mut c_char,
    ) -> *mut c_char;
    fn mikiri_desktop_free_string(ptr: *mut c_char);
}

pub fn active_isa() -> &'static str {
    unsafe {
        let p = mikiri_desktop_active_isa();
        if p.is_null() {
            "CPU"
        } else {
            CStr::from_ptr(p).to_str().unwrap_or("CPU")
        }
    }
}

unsafe fn take_cpp_string(ptr: *mut c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
    mikiri_desktop_free_string(ptr);
    s
}

/// Thread-safe handle to an immutable loaded `MikiriModel` (`std::shared_ptr<const MikiriModel>`).
pub struct MikiriModel {
    ptr: *mut c_void,
}

unsafe impl Send for MikiriModel {}
unsafe impl Sync for MikiriModel {}

impl Drop for MikiriModel {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            unsafe { mikiri_desktop_free_model(self.ptr) };
            self.ptr = std::ptr::null_mut();
        }
    }
}

impl MikiriModel {
    pub fn load_file(path: &str) -> Result<Self, String> {
        let c_path =
            CString::new(path).map_err(|_| "Invalid model path (contains NUL)".to_string())?;
        let mut err_ptr: *mut c_char = std::ptr::null_mut();
        let ptr = unsafe { mikiri_desktop_load_file(c_path.as_ptr(), &mut err_ptr) };
        if ptr.is_null() {
            let msg = unsafe { take_cpp_string(err_ptr) };
            return Err(if msg.is_empty() {
                format!("Failed to load Mikiri model at {path}")
            } else {
                msg
            });
        }
        Ok(Self { ptr })
    }

    pub fn eval_round_batch(
        &self,
        seat: i32,
        east_only: bool,
        bot: &str,
        top_k: i32,
        with_outcome: bool,
        mask_private: bool,
        events_json: &str,
    ) -> Result<String, String> {
        let c_bot = CString::new(bot).map_err(|_| "Invalid bot string".to_string())?;
        let c_ev = CString::new(events_json).map_err(|_| "Invalid events JSON".to_string())?;
        let mut err_ptr: *mut c_char = std::ptr::null_mut();
        let out_ptr = unsafe {
            mikiri_desktop_eval_round_batch(
                self.ptr,
                seat,
                if east_only { 1 } else { 0 },
                c_bot.as_ptr(),
                top_k,
                if with_outcome { 1 } else { 0 },
                if mask_private { 1 } else { 0 },
                c_ev.as_ptr(),
                &mut err_ptr,
            )
        };
        if out_ptr.is_null() {
            let msg = unsafe { take_cpp_string(err_ptr) };
            return Err(if msg.is_empty() {
                "Mikiri round evaluation failed".to_string()
            } else {
                msg
            });
        }
        Ok(unsafe { take_cpp_string(out_ptr) })
    }

    pub fn eval_whatif(
        &self,
        seat: i32,
        east_only: bool,
        bot: &str,
        top_k: i32,
        mask_private: bool,
        events_json: &str,
    ) -> Result<String, String> {
        let c_bot = CString::new(bot).map_err(|_| "Invalid bot string".to_string())?;
        let c_ev = CString::new(events_json).map_err(|_| "Invalid events JSON".to_string())?;
        let mut err_ptr: *mut c_char = std::ptr::null_mut();
        let out_ptr = unsafe {
            mikiri_desktop_eval_whatif(
                self.ptr,
                seat,
                if east_only { 1 } else { 0 },
                c_bot.as_ptr(),
                top_k,
                if mask_private { 1 } else { 0 },
                c_ev.as_ptr(),
                &mut err_ptr,
            )
        };
        if out_ptr.is_null() {
            let msg = unsafe { take_cpp_string(err_ptr) };
            return Err(if msg.is_empty() {
                "Mikiri What-If evaluation failed".to_string()
            } else {
                msg
            });
        }
        Ok(unsafe { take_cpp_string(out_ptr) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn active_isa_matches_target_architecture() {
        let isa = active_isa();
        #[cfg(target_arch = "aarch64")]
        assert_eq!(isa, "NEON");
        #[cfg(all(target_arch = "x86_64", target_os = "macos"))]
        assert!(
            matches!(isa, "AVX2" | "SSE2"),
            "Unexpected macOS x86_64 ISA: {isa}"
        );
        #[cfg(all(target_arch = "x86_64", not(target_os = "macos")))]
        assert!(
            matches!(isa, "AVX-512" | "AVX2" | "SSE2"),
            "Unexpected x86_64 ISA: {isa}"
        );
        println!("Active Mikiri ISA: {isa} (os={}, arch={})", std::env::consts::OS, std::env::consts::ARCH);
    }

    #[test]
    fn incomplete_model_is_a_load_error() {
        let file = tempfile::NamedTempFile::new().unwrap();
        assert!(MikiriModel::load_file(file.path().to_str().unwrap()).is_err());
    }

    #[test]
    fn checks_round_and_whatif_with_local_models() {
        let Ok(dir) = std::env::var("MIKIRI_MODEL_DIR") else {
            return;
        };
        for (name, players, bot) in [
            ("riichi-4p-2613.safetensors", 4, "B"),
            ("riichi-4p-H-2613.safetensors", 4, "H"),
            ("riichi-3p-2613.safetensors", 3, "B"),
        ] {
            let model = MikiriModel::load_file(&format!("{dir}/{name}")).unwrap();
            let mut hands = vec![vec!["?"; 13]; players];
            hands[0] = "1m 9m 1p 2p 3p 4p 5p 6p 7s 8s 9s E E"
                .split_whitespace()
                .collect();
            let prefix = json!([
                {"type":"start_kyoku","bakaze":"E","kyoku":1,"honba":0,"kyotaku":0,
                 "oya":0,"scores":vec![if players==4 {25000} else {35000}; players],
                 "dora_marker":"1p","tehais":hands},
                {"type":"tsumo","actor":0,"pai":"5s"}
            ])
            .to_string();
            let batch = model
                .eval_round_batch(0, false, bot, 5, true, true, &prefix)
                .unwrap();
            let spot = model.eval_whatif(0, false, bot, 5, true, &prefix).unwrap();
            let steps: Value = serde_json::from_str(&batch).unwrap();
            let one: Value = serde_json::from_str(&spot).unwrap();
            let step = &steps.as_array().unwrap().last().unwrap()["step"];
            assert_eq!(step["acted"], true);
            assert_eq!(step["chosen_action"], one["chosen_action"]);
            assert!(model
                .eval_whatif(players as i32, false, bot, 5, true, &prefix)
                .is_err());
            println!("{name}: batch + what-if + seat limit passed");

            if players == 4 && bot == "B" {
                // A fully known hand and 37 draws with tsumogiri span >64 emitted frames.
                let mut events = vec![serde_json::from_str::<Value>(&prefix).unwrap()[0].clone()];
                let draws = "2m 2p 2s 3m 3p 3s 4m 4s 5m 5p 5s 6m 6s 7m 7p 7s 8m 8p 8s 9m 9p 9s S W N P F C 1m 1s 2p 2s 3m 3p 3s 4m 4p";
                for (i, tile) in draws.split_whitespace().enumerate() {
                    events.push(json!({"type":"tsumo","actor":i%4,"pai":tile}));
                    events.push(json!({"type":"dahai","actor":i%4,"pai":tile,"tsumogiri":true}));
                }
                let full = model
                    .eval_round_batch(0, false, bot, 5, true, true, &json!(events).to_string())
                    .unwrap();
                let full: Vec<Value> = serde_json::from_str(&full).unwrap();
                for idx in [57, 65, 73] {
                    let step = &full.iter().find(|s| s["ev_idx"] == idx).unwrap()["step"];
                    let partial = serde_json::to_string(&events[..=idx]).unwrap();
                    let spot = model.eval_whatif(0, false, bot, 5, true, &partial).unwrap();
                    let single: Value = serde_json::from_str(&spot).unwrap();
                    assert_eq!(step["chosen_action"], single["chosen_action"]);
                    let delta = (step["top_k"][0]["prob"].as_f64().unwrap()
                        - single["top_k"][0]["prob"].as_f64().unwrap())
                    .abs();
                    assert!(delta < 1e-4, "event {idx}, top probability delta {delta}");
                    println!(
                        "event {idx}, action {}, top probability delta {delta}",
                        step["chosen_action"]
                    );
                }
            }
        }
    }
}
