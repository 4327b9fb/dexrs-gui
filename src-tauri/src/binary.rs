//! dexrs 二进制的发现与安装（从 GitHub Releases 下载并校验 SHA256）。

use crate::DownloadCancel;
use serde::Serialize;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

const RELEASE_API: &str = "https://api.github.com/repos/Arsylk/dexrs/releases/latest";

pub const DOWNLOAD_CANCELLED: &str = "DOWNLOAD_CANCELLED";

fn bin_name() -> &'static str {
    if cfg!(windows) {
        "dexrs.exe"
    } else {
        "dexrs"
    }
}

fn app_bin_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("resolve app data dir: {e}"))?;
    Ok(dir.join("bin"))
}

fn find_in_path() -> Option<PathBuf> {
    let env = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&env) {
        let p = dir.join(bin_name());
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn version_of(bin: &Path) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.arg("--version");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?.stdout;
    let s = String::from_utf8_lossy(&out);
    let line = s.lines().next().unwrap_or("").trim().to_string();
    if line.is_empty() {
        None
    } else {
        Some(line)
    }
}

#[derive(Serialize)]
pub struct Detection {
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    /// custom = 手动指定，app = 应用数据目录，path = 系统 PATH
    pub source: &'static str,
}

fn detect_one(bin: &Path, source: &'static str) -> Detection {
    Detection {
        found: true,
        path: Some(bin.display().to_string()),
        version: version_of(bin),
        source,
    }
}

fn not_found() -> Detection {
    Detection {
        found: false,
        path: None,
        version: None,
        source: "none",
    }
}

/// 解析当前应使用的 dexrs 二进制：自定义路径 → 应用数据目录 → PATH。
///
/// `custom` 未提供时回退到设置中保存的 `dexrs_path`，
/// 保证 run/cancel 等后端消费者同样遵循用户配置。
pub fn resolve_binary(app: &AppHandle, custom: Option<&str>) -> Result<Option<Detection>, String> {
    let effective: Option<String> = match custom {
        Some(c) if !c.trim().is_empty() => Some(c.trim().to_string()),
        _ => crate::settings::read_settings(app)
            .get("dexrs_path")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .filter(|s| !s.trim().is_empty()),
    };
    if let Some(c) = effective {
        let p = PathBuf::from(c.trim());
        if p.is_file() {
            return Ok(Some(detect_one(&p, "custom")));
        }
        return Err(format!("指定的路径不存在或不是文件：{}", c.trim()));
    }
    if let Ok(dir) = app_bin_dir(app) {
        let p = dir.join(bin_name());
        if p.is_file() {
            return Ok(Some(detect_one(&p, "app")));
        }
    }
    if let Some(p) = find_in_path() {
        return Ok(Some(detect_one(&p, "path")));
    }
    Ok(Some(not_found()))
}

#[tauri::command]
pub async fn detect_dexrs(app: AppHandle, custom: Option<String>) -> Result<Detection, String> {
    // 检测含 PATH 扫描与 --version 子进程调用，移入阻塞线程池
    tauri::async_runtime::spawn_blocking(move || {
        Ok(resolve_binary(&app, custom.as_deref())?.unwrap_or_else(not_found))
    })
    .await
    .map_err(|e| format!("检测线程异常退出：{e}"))?
}

// ---------- download & install ----------

/// 代理为空时直连；否则按主流加速服务格式拼接：`{proxy}/{原始 URL}`。
fn apply_gh_proxy(url: &str, proxy: Option<&str>) -> String {
    match proxy {
        Some(p) if !p.trim().is_empty() => {
            format!("{}/{}", p.trim().trim_end_matches('/'), url)
        }
        _ => url.to_string(),
    }
}

fn http_get(url: &str) -> Result<ureq::Response, String> {
    ureq::get(url)
        .set("User-Agent", "dexrs-gui/0.1 (+github.com/Arsylk/dexrs)")
        .timeout(Duration::from_secs(90))
        .call()
        .map_err(|e| format!("HTTP 请求失败：{e}"))
}

fn gh_platform_tag() -> Result<String, String> {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x86_64",
        "aarch64" => "aarch64",
        other => return Err(format!("暂不支持的架构：{other}")),
    };
    Ok(format!("{arch}-{}", std::env::consts::OS))
}

fn emit_dl(app: &AppHandle, phase: &str, message: &str, received: u64, total: u64) {
    let _ = app.emit(
        "dexrs-download",
        serde_json::json!({
            "phase": phase,
            "message": message,
            "received": received,
            "total": total,
        }),
    );
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn download_to_file(
    app: &AppHandle,
    url: &str,
    dest: &Path,
    phase: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<u64, String> {
    let resp = http_get(url)?;
    let total: u64 = resp
        .header("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);

    let mut reader = resp.into_reader();
    let mut file = fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 64 * 1024];
    let mut received: u64 = 0;
    let mut last_emit: u64 = 0;
    loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = fs::remove_file(dest);
            return Err(DOWNLOAD_CANCELLED.into());
        }
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        received += n as u64;
        if received - last_emit >= 512 * 1024 {
            last_emit = received;
            emit_dl(
                app,
                phase,
                &format!("已下载 {:.1} MB / {}", received as f64 / 1048576.0, if total > 0 { format!("{:.1} MB", total as f64 / 1048576.0) } else { "未知大小".to_string() }),
                received,
                total,
            );
        }
    }
    file.flush().ok();
    Ok(total)
}

/// 在解压目录（浅层递归）中查找 dexrs 可执行文件。
fn find_extracted_bin(dir: &Path) -> Option<PathBuf> {
    let mut stack = vec![dir.to_path_buf()];
    let mut depth = 0;
    while let Some(d) = stack.pop() {
        if depth > 3 {
            continue;
        }
        depth += 1;
        if let Ok(entries) = fs::read_dir(&d) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() && p.file_name().map(|n| n == bin_name()).unwrap_or(false) {
                    return Some(p);
                }
                if p.is_dir() {
                    stack.push(p);
                }
            }
        }
    }
    None
}

#[tauri::command]
pub async fn download_dexrs(
    app: AppHandle,
    cancel: State<'_, DownloadCancel>,
) -> Result<Detection, String> {
    let flag = cancel.0.clone();
    flag.store(false, Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || download_impl(app, flag))
        .await
        .map_err(|e| format!("download task join error: {e}"))?
}

/// 用给定的代理（或直连）请求 Release API，返回最新版本号以验证连通性。
#[tauri::command]
pub async fn test_gh_proxy(proxy: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = apply_gh_proxy(RELEASE_API, Some(proxy.trim()));
        let resp = http_get(&url)?;
        let json: serde_json::Value = resp
            .into_json()
            .map_err(|e| format!("解析失败：{e}"))?;
        let tag = json["tag_name"]
            .as_str()
            .ok_or("响应缺少 tag_name")?
            .to_string();
        Ok(tag)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

/// 从版本字符串 / release tag 中提取 (major, minor, patch)。
fn parse_semver(s: &str) -> Option<(u64, u64, u64)> {
    let mut best: Option<(u64, u64, u64)> = None;
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
                i += 1;
            }
            let part = &s[start..i];
            let nums: Vec<u64> = part
                .split('.')
                .filter_map(|x| x.parse::<u64>().ok())
                .collect();
            if nums.len() >= 3 && nums.iter().take(3).all(|n| *n > 0 || true) {
                let cand = (nums[0], nums[1], nums[2]);
                if best.map(|b| cand > b).unwrap_or(true) {
                    best = Some(cand);
                }
            }
        } else {
            i += 1;
        }
    }
    best
}

#[derive(serde::Serialize)]
pub struct UpdateInfo {
    pub current: Option<String>,
    pub latest_tag: String,
    pub update_available: bool,
    pub notes: Option<String>,
}

/// 比对本地 dexrs 版本与 GitHub latest release；有更新时返回 true。
#[tauri::command]
pub async fn check_dexrs_update(
    app: AppHandle,
    custom: Option<String>,
) -> Result<UpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let det = resolve_binary(&app, custom.as_deref())?.unwrap_or_else(not_found);
        let proxy = crate::settings::gh_proxy(&app);
        let resp = http_get(&apply_gh_proxy(RELEASE_API, proxy.as_deref()))?;
        let json: serde_json::Value = resp.into_json().map_err(|e| format!("解析 Release 失败：{e}"))?;
        let tag = json["tag_name"]
            .as_str()
            .ok_or("响应缺少 tag_name")?
            .to_string();
        let notes = json["body"]
            .as_str()
            .map(|s| {
                let t = s.trim();
                if t.chars().count() > 400 {
                    t.chars().take(400).collect::<String>() + "…"
                } else {
                    t.to_string()
                }
            })
            .filter(|s| !s.is_empty());
        let latest = parse_semver(&tag);
        let current = det.version.as_deref().and_then(parse_semver);
        let update_available = match (current, latest) {
            (Some(c), Some(l)) => l > c,
            _ => false,
        };
        Ok(UpdateInfo {
            current: det.version,
            latest_tag: tag,
            update_available,
            notes,
        })
    })
    .await
    .map_err(|e| format!("检查线程异常退出：{e}"))?
}

/// 应用数据目录路径（供前端「打开数据目录」使用）。
#[tauri::command]
pub fn app_data_dir(app: AppHandle) -> Result<String, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("获取应用数据目录失败：{e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败：{e}"))?;
    Ok(dir.display().to_string())
}

/// 置位取消标记；下载线程在读循环与阶段间隙轮询并中止。
#[tauri::command]
pub fn cancel_download(cancel: State<DownloadCancel>) {
    cancel.0.store(true, Ordering::SeqCst);
}

fn download_impl(app: AppHandle, cancel: Arc<AtomicBool>) -> Result<Detection, String> {
    let proxy = crate::settings::gh_proxy(&app);
    let platform = gh_platform_tag()?;

    if cancel.load(Ordering::SeqCst) {
        return Err(DOWNLOAD_CANCELLED.into());
    }
    emit_dl(&app, "resolve", "查询最新 Release…", 0, 0);
    let resp = http_get(&apply_gh_proxy(RELEASE_API, proxy.as_deref()))?;
    let json: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Release JSON 失败：{e}"))?;
    let tag = json["tag_name"]
        .as_str()
        .ok_or("Release 数据缺少 tag_name")?
        .to_string();
    let assets = json["assets"].as_array().ok_or("Release 数据缺少 assets")?;

    let asset = assets
        .iter()
        .find(|a| {
            a["name"]
                .as_str()
                .map(|n| n.contains(&platform))
                .unwrap_or(false)
        })
        .ok_or_else(|| format!("Release {tag} 中没有匹配 {platform} 的资产"))?;
    let asset_name = asset["name"].as_str().ok_or("资产缺少名称")?.to_string();
    let asset_url = asset["browser_download_url"]
        .as_str()
        .ok_or("资产缺少下载链接")?
        .to_string();

    let bin_dir = app_bin_dir(&app)?;
    fs::create_dir_all(&bin_dir).map_err(|e| e.to_string())?;
    let archive_path = bin_dir.join(&asset_name);

    if cancel.load(Ordering::SeqCst) {
        return Err(DOWNLOAD_CANCELLED.into());
    }
    emit_dl(&app, "download", &format!("下载 {asset_name} …"), 0, 0);
    let total = download_to_file(
        &app,
        &apply_gh_proxy(&asset_url, proxy.as_deref()),
        &archive_path,
        "download",
        &cancel,
    )?;
    emit_dl(&app, "download", &format!("下载完成（{total} 字节）"), total, total);

    if cancel.load(Ordering::SeqCst) {
        let _ = fs::remove_file(&archive_path);
        return Err(DOWNLOAD_CANCELLED.into());
    }
    // SHA256 校验（Release 提供 SHA256SUMS.txt；缺失时提示但继续）
    let sums_url = apply_gh_proxy(
        &format!("https://github.com/Arsylk/dexrs/releases/download/{tag}/SHA256SUMS.txt"),
        proxy.as_deref(),
    );
    match http_get(&sums_url) {
        Ok(resp) => {
            let mut text = String::new();
            if resp
                .into_reader()
                .read_to_string(&mut text)
                .is_ok()
            {
                let actual = sha256_file(&archive_path)?;
                let expected = text
                    .lines()
                    .find(|l| l.split_whitespace().nth(1) == Some(asset_name.as_str()))
                    .and_then(|l| l.split_whitespace().next())
                    .map(|s| s.to_lowercase());
                match expected {
                    Some(exp) if exp != actual => {
                        let _ = fs::remove_file(&archive_path);
                        return Err(format!(
                            "SHA256 校验失败：期望 {exp}，实际 {actual}。已删除下载文件。"
                        ));
                    }
                    Some(_) => emit_dl(&app, "verify", "SHA256 校验通过", total, total),
                    None => emit_dl(&app, "verify", "SHA256SUMS 中未找到该资产，跳过校验", total, total),
                }
            }
        }
        Err(_) => emit_dl(&app, "verify", "无法获取 SHA256SUMS.txt，跳过校验", total, total),
    }

    if cancel.load(Ordering::SeqCst) {
        let _ = fs::remove_file(&archive_path);
        return Err(DOWNLOAD_CANCELLED.into());
    }
    // 解压（Linux/macOS 为 tar.gz；Windows 资产同样可用系统自带 bsdtar 处理）
    emit_dl(&app, "extract", "解压中…", total, total);
    let mut cmd = Command::new("tar");
    cmd.args([
        "-xf",
        &archive_path.display().to_string(),
        "-C",
        &bin_dir.display().to_string(),
    ]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let status = cmd
        .status()
        .map_err(|e| format!("调用 tar 失败：{e}"))?;
    if !status.success() {
        return Err(format!("解压失败，tar 退出码 {:?}", status.code()));
    }
    let _ = fs::remove_file(&archive_path);

    let extracted = find_extracted_bin(&bin_dir).ok_or("解压后未找到 dexrs 可执行文件")?;
    let target = bin_dir.join(bin_name());
    if extracted != target {
        fs::copy(&extracted, &target).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&extracted);
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&target, fs::Permissions::from_mode(0o755));
    }

    emit_dl(&app, "done", &format!("已安装到 {}", target.display()), total, total);
    Ok(detect_one(&target, "app"))
}
