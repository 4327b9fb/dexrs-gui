use std::path::PathBuf;
use tauri::AppHandle;

/// 保存 eval 产物：前端经对话框取得目标路径，字节由 base64 解码后传入。
#[tauri::command]
pub async fn save_eval_artifact(path: String, bytes: Vec<u8>) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if p.as_os_str().is_empty() {
        return Err("保存路径为空".into());
    }
    let p2 = p.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(parent) = p2.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("创建目录失败：{e}"))?;
        }
        std::fs::write(&p2, &bytes).map_err(|e| format!("写入文件失败：{e}"))
    })
    .await
    .map_err(|e| format!("保存线程异常退出：{e}"))??;
    Ok(path)
}

use serde::Serialize;

#[derive(Serialize)]
pub struct EvalScriptPaths {
    pub script_path: String,
    pub artifacts_dir: String,
}

/// 保存 eval 脚本到应用数据目录，并创建配套产物目录。
#[tauri::command]
pub async fn save_eval_script(app: AppHandle, content: String) -> Result<EvalScriptPaths, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("获取应用数据目录失败：{e}"))?
        .join("eval-scripts");
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let script_path = dir.join(format!("eval-{ts}.js"));
    let artifacts_dir = dir.join(format!("artifacts-{ts}"));
    std::fs::create_dir_all(&artifacts_dir).map_err(|e| format!("创建目录失败：{e}"))?;
    let sp = script_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(&sp, content.as_bytes()).map_err(|e| format!("写入脚本失败：{e}"))
    })
    .await
    .map_err(|e| format!("保存线程异常退出：{e}"))??;
    Ok(EvalScriptPaths {
        script_path: script_path.display().to_string(),
        artifacts_dir: artifacts_dir.display().to_string(),
    })
}

/// 脚本驱动仅 Unix 平台可用（dexrs --script 在 Windows 明确不支持）。
#[tauri::command]
pub fn script_supported() -> bool {
    #[cfg(unix)]
    {
        true
    }
    #[cfg(not(unix))]
    {
        false
    }
}
