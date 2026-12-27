//! 代码浏览器后端：枚举导出目录的文件树、按需读取文本文件。
//!
//! 安全与限额：限制最大文件数与递归深度；读取单文件最多 2 MiB（超限截断并标记）。

use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_FILES: usize = 20_000;
const MAX_DEPTH: usize = 14;
const READ_LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Serialize)]
pub struct TreeEntry {
    /// 相对根目录的 POSIX 风格路径
    pub path: String,
    pub size: u64,
}

#[derive(Serialize)]
pub struct TextFile {
    pub content: String,
    /// 是否因超过 READ_LIMIT 被截断
    pub truncated: bool,
    pub size: u64,
}

fn walk(dir: &Path, rel: &str, depth: usize, out: &mut Vec<TreeEntry>) -> Result<(), String> {
    if depth > MAX_DEPTH || out.len() >= MAX_FILES {
        return Ok(());
    }
    let mut entries: Vec<_> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        if out.len() >= MAX_FILES {
            break;
        }
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" || name == "target" {
            continue;
        }
        let p = e.path();
        let child_rel = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if p.is_dir() {
            walk(&p, &child_rel, depth + 1, out)?;
        } else {
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            out.push(TreeEntry { path: child_rel, size });
        }
    }
    Ok(())
}

/// 列出导出目录下的全部文件（相对路径 + 大小）。
#[tauri::command]
pub async fn list_source_tree(root: String) -> Result<Vec<TreeEntry>, String> {
    // 大目录递归枚举是阻塞操作，移入阻塞线程池
    tauri::async_runtime::spawn_blocking(move || {
        let root_path = PathBuf::from(&root);
        if !root_path.is_dir() {
            return Err("NOT_A_DIRECTORY".into());
        }
        let mut out = Vec::new();
        walk(&root_path, "", 0, &mut out)?;
        Ok(out)
    })
    .await
    .map_err(|e| format!("枚举线程异常退出：{e}"))?
}

/// 读取文本文件（最多 2 MiB，超出截断）。
#[tauri::command]
pub async fn read_source_file(path: String) -> Result<TextFile, String> {
    tauri::async_runtime::spawn_blocking(move || read_impl(&path))
        .await
        .map_err(|e| format!("读取线程异常退出：{e}"))?
}

fn read_impl(path: &str) -> Result<TextFile, String> {
    let p = PathBuf::from(path);
    let meta = fs::metadata(&p).map_err(|e| e.to_string())?;
    if meta.is_dir() {
        return Err("NOT_A_FILE".into());
    }
    let size = meta.len();
    let mut f = fs::File::open(&p).map_err(|e| e.to_string())?;
    let take = size.min(READ_LIMIT + 1) as usize;
    let mut buf = vec![0u8; take];
    f.read_exact(&mut buf).map_err(|e| e.to_string())?;
    let truncated = size > READ_LIMIT;
    if truncated {
        // 在 UTF-8 字符边界上安全截断
        let mut cut = READ_LIMIT as usize;
        while cut > 0 && std::str::from_utf8(&buf[..cut]).is_err() {
            cut -= 1;
        }
        buf.truncate(cut);
    }
    let content = String::from_utf8_lossy(&buf).to_string();
    Ok(TextFile {
        content,
        truncated,
        size,
    })
}
