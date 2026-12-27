//! dexrs MCP 服务面板：以 loopback HTTP 模式托管 `dexrs mcp`，
//! 把当前 APK 暴露给外部 MCP 客户端（如 AI Agent）。

use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::binary::{resolve_binary, CREATE_NO_WINDOW};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub struct McpState {
    inner: Arc<Mutex<Option<McpProc>>>,
}

impl Default for McpState {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(None)),
        }
    }
}

struct McpProc {
    child: Child,
    port: u16,
    input: String,
    token: Option<String>,
}

#[derive(Serialize)]
pub struct McpStatus {
    pub running: bool,
    pub port: u16,
    pub input: String,
    pub token: Option<String>,
}

#[derive(Serialize)]
pub struct McpStartInfo {
    pub port: u16,
    /// 给 MCP 客户端的配置片段（HTTP Streamable）
    pub config_http: String,
    /// stdio 等价配置（客户端直启 dexrs mcp）
    pub config_stdio: String,
    pub status: McpStatus,
}

impl McpProc {
    fn status(&self) -> McpStatus {
        McpStatus {
            running: true,
            port: self.port,
            input: self.input.clone(),
            token: self.token.clone(),
        }
    }

    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn config_http(&self) -> String {
        let mut obj = serde_json::json!({
            "mcpServers": {
                "dexrs": {
                    "url": format!("http://127.0.0.1:{}", self.port)
                }
            }
        });
        if let Some(tok) = &self.token {
            obj["mcpServers"]["dexrs"]["headers"] = serde_json::json!({
                "Authorization": format!("Bearer {}", tok)
            });
        }
        serde_json::to_string_pretty(&obj).unwrap_or_else(|_| "{}".into())
    }

    fn config_stdio(&self, bin: &str) -> String {
        let mut args = vec!["mcp".to_string(), "--input".to_string(), self.input.clone()];
        if let Some(tok) = &self.token {
            args.push("--auth-token".to_string());
            args.push(tok.clone());
        }
        let obj = serde_json::json!({
            "mcpServers": {
                "dexrs": {
                    "command": bin,
                    "args": args
                }
            }
        });
        serde_json::to_string_pretty(&obj).unwrap_or_else(|_| "{}".into())
    }
}

/// 读取 MCP 子进程 stderr/stdout，若进程在启动后立刻退出则返回错误文本。
fn drain_for_error(child: &mut Child) -> Option<String> {
    if let Ok(Some(_)) = child.try_wait() {
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        return Some(if err.is_empty() {
            "dexrs mcp 启动后立即退出".to_string()
        } else {
            err.lines().last().unwrap_or("").to_string()
        });
    }
    None
}

/// 启动 MCP 服务（HTTP，仅监听 127.0.0.1）。若已有实例在跑则返回其状态。
#[tauri::command]
pub async fn mcp_start(
    app: AppHandle,
    state: State<'_, McpState>,
    input: String,
    port: u16,
    token: Option<String>,
) -> Result<McpStartInfo, String> {
    let inner = state.inner.clone();
    let bin = {
        let detection = resolve_binary(&app, None)?;
        let detection = detection
            .filter(|d| d.found)
            .ok_or("DEXRS_BIN_NOT_FOUND: dexrs binary not found")?;
        detection.path.ok_or("dexrs 路径为空")?
    };
    let path = PathBuf::from(&input);
    if !path.exists() {
        return Err(format!("输入不存在：{input}"));
    }
    if port == 0 {
        return Err("端口不能为 0".to_string());
    }

    let bin_clone = bin.clone();
    let input_clone = input.clone();
    let token_clone = token.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut inner = match inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(proc) = inner.as_mut() {
            if proc.alive() {
                let bin_path = bin_clone.clone();
                return Ok(McpStartInfo {
                    port: proc.port,
                    config_http: proc.config_http(),
                    config_stdio: proc.config_stdio(&bin_path),
                    status: proc.status(),
                });
            }
            // 死进程：清理后重启
            let _ = proc.child.kill();
            let _ = proc.child.wait();
            *inner = None;
        }

        let cache_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|e| format!("无法确定缓存目录：{e}"))?
            .join("dexrs-mcp-cache");
        std::fs::create_dir_all(&cache_dir).map_err(|e| format!("创建缓存目录失败：{e}"))?;

        let mut cmd = Command::new(&bin_clone);
        cmd.arg("mcp")
            .arg("--http")
            .arg(format!("127.0.0.1:{}", port))
            .arg("--input")
            .arg(&input_clone)
            .arg("--cache-dir")
            .arg(&cache_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        if let Some(tok) = &token_clone {
            cmd.arg("--auth-token").arg(tok);
        }
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().map_err(|e| format!("启动 dexrs mcp 失败：{e}"))?;
        // 给进程一点时间失败（端口占用等）
        std::thread::sleep(std::time::Duration::from_millis(600));
        if let Some(err) = drain_for_error(&mut child) {
            let _ = child.kill();
            return Err(format!("MCP 启动失败：{err}"));
        }

        let proc = McpProc {
            child,
            port,
            input: input_clone,
            token: token_clone,
        };
        let info = McpStartInfo {
            port: proc.port,
            config_http: proc.config_http(),
            config_stdio: proc.config_stdio(&bin_clone),
            status: proc.status(),
        };
        *inner = Some(proc);
        Ok(info)
    })
    .await
    .map_err(|e| format!("MCP 线程异常退出：{e}"))?
}

/// 停止 MCP 服务。
#[tauri::command]
pub async fn mcp_stop(state: State<'_, McpState>) -> Result<(), String> {
    let inner = state.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut inner = match inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(mut proc) = inner.take() {
            let _ = proc.child.kill();
            let _ = proc.child.wait();
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("MCP 线程异常退出：{e}"))?
}

/// 查询 MCP 服务状态。
#[tauri::command]
pub async fn mcp_status(state: State<'_, McpState>) -> Result<McpStatus, String> {
    let inner = state.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut inner = match inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let not_running = McpStatus {
            running: false,
            port: 0,
            input: String::new(),
            token: None,
        };
        match inner.as_mut() {
            Some(proc) => {
                if proc.alive() {
                    Ok(proc.status())
                } else {
                    let _ = proc.child.kill();
                    let _ = proc.child.wait();
                    *inner = None;
                    Ok(not_running)
                }
            }
            None => Ok(not_running),
        }
    })
    .await
    .map_err(|e| format!("MCP 线程异常退出：{e}"))?
}
