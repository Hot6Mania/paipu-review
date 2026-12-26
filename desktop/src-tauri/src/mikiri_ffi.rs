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
        let c_path = CString::new(path).map_err(|_| "Invalid model path (contains NUL)".to_string())?;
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
