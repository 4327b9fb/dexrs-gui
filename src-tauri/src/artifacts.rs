use std::path::PathBuf;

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
