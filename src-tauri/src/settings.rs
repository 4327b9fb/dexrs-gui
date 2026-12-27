//! 设置持久化：`app_config_dir()/settings.json`

use serde_json::Value;
use std::{fs, path::PathBuf};
use tauri::{AppHandle, Manager};

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("resolve config dir: {e}"))?;
    Ok(dir.join("settings.json"))
}

pub(crate) fn read_settings(app: &AppHandle) -> Value {
    match settings_path(app).and_then(|p| fs::read_to_string(p).map_err(|e| e.to_string())) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|_| Value::Object(Default::default())),
        Err(_) => Value::Object(Default::default()),
    }
}

/// 读取 gh_proxy 设置（空/未配置返回 None）。
pub(crate) fn gh_proxy(app: &AppHandle) -> Option<String> {
    let v = read_settings(app)
        .get("gh_proxy")?
        .as_str()?
        .trim()
        .to_string();
    if v.is_empty() {
        None
    } else {
        Some(v)
    }
}

#[tauri::command]
pub async fn get_settings(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || read_settings(&app))
        .await
        .map_err(|e| format!("读取线程异常退出：{e}"))
}

#[tauri::command]
pub async fn set_settings(app: AppHandle, settings: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_settings(&app, &settings))
        .await
        .map_err(|e| format!("写入线程异常退出：{e}"))?
}

fn write_settings(app: &AppHandle, settings: &Value) -> Result<(), String> {
    let path = settings_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())
}
