//! Persists and restores the main desktop window's size, position, and maximized state.

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SavedWindowState {
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    maximized: bool,
    #[serde(default)]
    fullscreen: bool,
}

fn state_file_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_local_data_dir().ok()?;
    let _ = fs::create_dir_all(&dir);
    Some(dir.join("window-state.json"))
}

pub fn restore_window_state(app: &AppHandle, window: &WebviewWindow) {
    let Some(path) = state_file_path(app) else {
        return;
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(st) = serde_json::from_str::<SavedWindowState>(&raw) else {
        return;
    };

    if st.width >= 900 && st.width <= 7680 && st.height >= 640 && st.height <= 4320 {
        let _ = window.set_size(PhysicalSize::new(st.width, st.height));
    }

    // Ensure saved position falls on an active monitor (guards against unplugged secondary displays)
    let on_visible_monitor = window
        .available_monitors()
        .ok()
        .map(|monitors| {
            monitors.iter().any(|m| {
                let pos = m.position();
                let sz = m.size();
                let right = pos.x + sz.width as i32;
                let bottom = pos.y + sz.height as i32;
                st.x + 80 >= pos.x && st.x < right - 80 && st.y + 40 >= pos.y && st.y < bottom - 40
            })
        })
        .unwrap_or(false);

    if on_visible_monitor {
        let _ = window.set_position(PhysicalPosition::new(st.x, st.y));
    }

    if st.fullscreen {
        let _ = window.set_fullscreen(true);
    } else if st.maximized {
        let _ = window.maximize();
    }
}

pub fn save_window_state(app: &AppHandle, window: &WebviewWindow) {
    let Some(path) = state_file_path(app) else {
        return;
    };
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let maximized = !fullscreen && window.is_maximized().unwrap_or(false);
    let Ok(size) = window.inner_size() else {
        return;
    };
    let Ok(pos) = window.outer_position() else {
        return;
    };
    if size.width < 400 || size.height < 300 || pos.x <= -20000 || pos.y <= -20000 {
        return;
    }

    // If currently maximized or fullscreen, preserve the previous windowed size/pos if available
    let mut to_save = SavedWindowState {
        width: size.width,
        height: size.height,
        x: pos.x,
        y: pos.y,
        maximized,
        fullscreen,
    };
    if maximized || fullscreen {
        if let Ok(prev_raw) = fs::read_to_string(&path) {
            if let Ok(prev) = serde_json::from_str::<SavedWindowState>(&prev_raw) {
                to_save.width = prev.width;
                to_save.height = prev.height;
                to_save.x = prev.x;
                to_save.y = prev.y;
            }
        }
    }

    if let Ok(json) = serde_json::to_string(&to_save) {
        let _ = fs::write(&path, json);
    }
}
