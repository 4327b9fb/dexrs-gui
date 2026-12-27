//! dexrs LSP 会话客户端：spawn `dexrs lsp`，通过 `Content-Length` 帧协议通信。
//!
//! 协议：LSP 3.17 over stdio（docs/DAEMON.md §4.1），JSON-RPC id 关联请求/响应；
//! 服务端请求一律回 `null` 结果，通知忽略。所有阻塞操作移入阻塞线程池。

use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicI64, Ordering},
};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

use crate::binary::resolve_binary;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(60);
/// 守护模式：空闲会话保活时长；超过后在下一次打开/关闭时懒回收。
const IDLE_KEEP_ALIVE: Duration = Duration::from_secs(5 * 60);
/// 空闲池上限：超过时立即回收最旧的会话进程。
const IDLE_POOL_MAX: usize = 2;
const OPEN_PROJECT_TIMEOUT: Duration = Duration::from_secs(180);

/// 一个 LSP 会话（一个 `dexrs lsp` 子进程）。
pub struct SessionHandle {
    #[allow(dead_code)]
    child: Child,
    client: LspClient,
    pub input: String,
    pub project_id: Mutex<Option<String>>,
    /// 复用时重建 SessionInfo 所需的会话元数据
    pub name: Option<String>,
    pub input_kind: Option<String>,
    pub target: Option<String>,
    pub cache_dir: Option<String>,
}

/// 空闲会话（session_close 后保活的 LSP 进程），重开同一输入时秒开。
pub struct IdleSession {
    /// key = "{input}|{target}"
    pub key: String,
    pub handle: Arc<SessionHandle>,
    pub last_used: std::time::Instant,
}

pub struct Sessions {
    /// Arc 化以便 async 命令把所有权移入 spawn_blocking 闭包
    pub map: Arc<Mutex<HashMap<String, Arc<SessionHandle>>>>,
    /// 守护池：已 close 但仍保活的进程
    pub idle: Arc<Mutex<Vec<IdleSession>>>,
}

impl Default for Sessions {
    fn default() -> Self {
        Self {
            map: Arc::new(Mutex::new(HashMap::new())),
            idle: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

/// 优雅终止一个保活会话。
fn shutdown_handle(h: &SessionHandle) {
    let _ = h.client.request("shutdown", Value::Null, Duration::from_secs(3));
    let _ = h.client.notify("exit", Value::Null);
}

/// 懒回收：清掉超时的空闲会话；若空闲池超上限，回收最旧的。
/// 返回被回收的数量。
fn reap_idle(idle: &Arc<Mutex<Vec<IdleSession>>>) -> usize {
    let mut pool = idle.lock().unwrap();
    let mut kept: Vec<IdleSession> = Vec::new();
    let mut reaped = 0usize;
    for it in pool.drain(..) {
        let expired = it.last_used.elapsed() > IDLE_KEEP_ALIVE;
        let dead = !it.handle.client.is_alive();
        if expired || dead {
            shutdown_handle(&it.handle);
            reaped += 1;
        } else {
            kept.push(it);
        }
    }
    while kept.len() > IDLE_POOL_MAX {
        // 最旧优先
        let min_idx = kept
            .iter()
            .enumerate()
            .min_by_key(|(_, it)| it.last_used)
            .map(|(i, _)| i)
            .unwrap();
        let old = kept.remove(min_idx);
        shutdown_handle(&old.handle);
        reaped += 1;
    }
    *pool = kept;
    reaped
}

// ---------- 帧协议 ----------

fn write_frame<W: Write>(w: &mut W, msg: &Value) -> Result<(), String> {
    let body = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
    write!(w, "Content-Length: {}\r\n\r\n", body.len()).map_err(|e| e.to_string())?;
    w.write_all(&body).map_err(|e| e.to_string())?;
    w.flush().map_err(|e| e.to_string())
}

/// 读取一个完整帧（header + body）。EOF 返回 None。
fn read_frame<R: BufRead>(r: &mut R) -> Result<Option<Value>, String> {
    let mut content_length: Option<usize> = None;
    loop {
        let mut line = String::new();
        let n = r.read_line(&mut line).map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(None);
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some(rest) = line
            .strip_prefix("Content-Length:")
            .or_else(|| line.strip_prefix("content-length:"))
        {
            content_length = rest.trim().parse::<usize>().ok();
        }
    }
    let len = content_length.ok_or_else(|| "帧缺少 Content-Length".to_string())?;
    if len > 16 * 1024 * 1024 {
        return Err(format!("帧超过 16 MiB 上限：{len}"));
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body).map_err(|e| e.to_string())?;
    serde_json::from_slice(&body).map(Some).map_err(|e| e.to_string())
}

// ---------- 客户端 ----------

type Pending = Arc<Mutex<HashMap<i64, std::sync::mpsc::Sender<Result<Value, String>>>>>;

pub struct LspClient {
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pending: Pending,
    next_id: AtomicI64,
    alive: Arc<AtomicBool>,
}

fn reader_loop<R: Read + Send + 'static>(
    mut r: BufReader<R>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pending: Pending,
    alive: Arc<AtomicBool>,
) {
    loop {
        match read_frame(&mut r) {
            Ok(Some(msg)) => {
                let id = msg.get("id").and_then(Value::as_i64);
                let method = msg.get("method").and_then(Value::as_str).map(str::to_string);
                if let Some(mid) = id {
                    if let Some(m) = method {
                        // 服务端请求：一律回 null 结果，避免服务端挂起
                        let _ = write_frame(
                            &mut *writer.lock().unwrap(),
                            &json!({"jsonrpc": "2.0", "id": mid, "result": null}),
                        );
                        let _ = m;
                        continue;
                    }
                    if let Some(tx) = pending.lock().unwrap().remove(&mid) {
                        if let Some(err) = msg.get("error") {
                            let text = err.get("message").and_then(Value::as_str).unwrap_or("未知错误");
                            let _ = tx.send(Err(format!("LSP 错误：{text}")));
                        } else {
                            let _ = tx.send(Ok(msg.get("result").cloned().unwrap_or(Value::Null)));
                        }
                    }
                }
                // 服务端通知（diagnostics / log 等）：忽略
            }
            Ok(None) => break,
            Err(_) => break,
        }
    }
    alive.store(false, Ordering::SeqCst);
    // 清空所有挂起请求
    let mut map = pending.lock().unwrap();
    for (_, tx) in map.drain() {
        let _ = tx.send(Err("LSP 连接已关闭".into()));
    }
}

impl LspClient {
    pub fn spawn<R: Read + Send + 'static, W: Write + Send + 'static>(read: R, write: W) -> LspClient {
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let alive = Arc::new(AtomicBool::new(true));
        let writer: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(Box::new(write)));
        let t_writer = writer.clone();
        let t_pending = pending.clone();
        let t_alive = alive.clone();
        std::thread::spawn(move || reader_loop(BufReader::new(read), t_writer, t_pending, t_alive));
        LspClient {
            writer,
            pending,
            next_id: AtomicI64::new(1),
            alive,
        }
    }

    fn send(&self, msg: &Value) -> Result<(), String> {
        write_frame(&mut *self.writer.lock().unwrap(), msg)
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    pub fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("LSP 会话已关闭".into());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = std::sync::mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let msg = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        if let Err(e) = self.send(&msg) {
            self.pending.lock().unwrap().remove(&id);
            return Err(format!("发送失败：{e}"));
        }
        match rx.recv_timeout(timeout) {
            Ok(res) => res,
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(format!("请求超时：{method}"))
            }
        }
    }

    pub fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.send(&json!({"jsonrpc": "2.0", "method": method, "params": params}))
    }
}

impl Drop for SessionHandle {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// ---------- Tauri 命令 ----------

#[derive(serde::Serialize)]
pub struct SessionInfo {
    pub session_id: String,
    pub project_id: Option<String>,
    pub name: Option<String>,
    pub input_kind: Option<String>,
    pub input: String,
    /// 反编译产物缓存根（--cache-dir），前端据此拼接类源码路径
    pub cache_dir: Option<String>,
    /// 反编译目标（java / kotlin）
    pub target: Option<String>,
}

/// 打开一个 LSP 会话：spawn `dexrs lsp` + initialize + dexrs/openProject。
#[tauri::command]
pub async fn session_open(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    input: String,
    target: Option<String>,
) -> Result<SessionInfo, String> {
    let map = sessions.map.clone();
    let idle = sessions.idle.clone();
    tauri::async_runtime::spawn_blocking(move || session_open_impl(&app, &map, &idle, &input, target.as_deref()))
        .await
        .map_err(|e| format!("会话线程异常退出：{e}"))?
}

fn session_open_impl(
    app: &AppHandle,
    map: &Arc<Mutex<HashMap<String, Arc<SessionHandle>>>>,
    idle: &Arc<Mutex<Vec<IdleSession>>>,
    input: &str,
    target: Option<&str>,
) -> Result<SessionInfo, String> {
    reap_idle(idle);
    let daemon_key = format!("{}|{}", input, target.unwrap_or("java"));

    // 守护复用：同一输入 + 目标存在保活进程时直接复用，秒开
    {
        let mut pool = idle.lock().unwrap();
        if let Some(pos) = pool.iter().position(|it| it.key == daemon_key) {
            let mut it = pool.remove(pos);
            if it.handle.client.is_alive() {
                let session_id = format!(
                    "s{}",
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_nanos())
                        .unwrap_or(0)
                );
                let h = it.handle.clone();
                map.lock().unwrap().insert(session_id.clone(), h);
                return Ok(SessionInfo {
                    session_id,
                    project_id: it.handle.project_id.lock().unwrap().clone(),
                    name: it.handle.name.clone(),
                    input_kind: it.handle.input_kind.clone(),
                    input: it.handle.input.clone(),
                    cache_dir: it.handle.cache_dir.clone(),
                    target: it.handle.target.clone(),
                });
            }
            shutdown_handle(&it.handle);
        }
    }

    let detection = resolve_binary(app, None)?;
    let detection = detection
        .filter(|d| d.found)
        .ok_or("DEXRS_BIN_NOT_FOUND: dexrs binary not found")?;
    let bin = detection.path.ok_or("dexrs 路径为空")?;
    let path = std::path::PathBuf::from(&input);
    if !path.exists() {
        return Err(format!("输入不存在：{input}"));
    }

    let cache_dir = app
        .path()
        .app_local_data_dir()
        .map(|d| d.join("dexrs-lsp-cache"))
        .map_err(|e| format!("无法确定缓存目录：{e}"))?;
    std::fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;
    let cache_dir_str = cache_dir.to_string_lossy().into_owned();

    let mut cmd = Command::new(bin);
    cmd.arg("lsp")
        .arg("--input")
        .arg(input)
        .arg("--cache-dir")
        .arg(&cache_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd.spawn().map_err(|e| format!("启动 dexrs lsp 失败：{e}"))?;
    let stdout = child.stdout.take().unwrap();
    let stdin: ChildStdin = child.stdin.take().unwrap();
    let client = LspClient::spawn(stdout, stdin);

    client
        .request(
            "initialize",
            json!({
                "processId": null,
                "rootUri": null,
                "capabilities": {},
            }),
            INITIALIZE_TIMEOUT,
        )
        .map_err(|e| format!("initialize 失败：{e}"))?;
    client.notify("initialized", json!({})).map_err(|e| e.to_string())?;

    let open_params = match target {
        Some(t) if t.eq_ignore_ascii_case("kotlin") => json!({ "input": input, "target": "kotlin" }),
        _ => json!({ "input": input }),
    };
    let proj = client
        .request("dexrs/openProject", open_params, OPEN_PROJECT_TIMEOUT)
        .map_err(|e| format!("打开项目失败：{e}"))?;
    let project_id = proj
        .get("projectId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let name = proj.get("name").and_then(Value::as_str).map(str::to_string);
    let input_kind = proj
        .get("inputKind")
        .and_then(Value::as_str)
        .map(str::to_string);

    let session_id = format!(
        "s{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let handle = Arc::new(SessionHandle {
        child,
        client,
        input: input.to_string(),
        project_id: Mutex::new(project_id.clone()),
        name: name.clone(),
        input_kind: input_kind.clone(),
        target: proj.get("target").and_then(Value::as_str).map(str::to_string),
        cache_dir: Some(cache_dir_str.clone()),
    });
    map.lock().unwrap().insert(session_id.clone(), handle);

    Ok(SessionInfo {
        session_id,
        project_id,
        name,
        input_kind,
        input: input.to_string(),
        cache_dir: Some(cache_dir_str),
        target: proj
            .get("target")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// 在会话上发起一次 LSP 请求（如 dexrs/listPackages、dexrs/smali、dexrs/references）。
#[tauri::command]
pub async fn session_request(
    sessions: State<'_, Sessions>,
    session_id: String,
    method: String,
    params: Value,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    let map = sessions.map.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let handle = {
            let map = map.lock().unwrap();
            map.get(&session_id).cloned().ok_or_else(|| format!("会话不存在：{session_id}"))?
        };
        let timeout = Duration::from_millis(timeout_ms.unwrap_or(60_000).max(1_000));
        handle.client.request(&method, params, timeout)
    })
    .await
    .map_err(|e| format!("请求线程异常退出：{e}"))?
}

/// 发送 LSP 通知（无 id、无响应），如 textDocument/didOpen 触发按需反编译。
#[tauri::command]
pub async fn session_notify(
    sessions: State<'_, Sessions>,
    session_id: String,
    method: String,
    params: Value,
) -> Result<(), String> {
    let map = sessions.map.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let handle = {
            let map = map.lock().unwrap();
            map.get(&session_id).cloned().ok_or_else(|| format!("会话不存在：{session_id}"))?
        };
        handle.client.notify(&method, params)
    })
    .await
    .map_err(|e| format!("通知线程异常退出：{e}"))?
}

/// 关闭所有活跃会话，返回关闭数量（菜单「关闭后台会话」用）。
#[tauri::command]
pub async fn session_close_all(sessions: State<'_, Sessions>) -> Result<usize, String> {
    let map = sessions.map.clone();
    let idle = sessions.idle.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut n = 0usize;
        let ids: Vec<String> = map.lock().unwrap().keys().cloned().collect();
        for id in ids {
            if let Some(h) = map.lock().unwrap().remove(&id) {
                shutdown_handle(&h);
                n += 1;
            }
        }
        let pool = idle.lock().unwrap().drain(..).collect::<Vec<_>>();
        for it in pool {
            shutdown_handle(&it.handle);
            n += 1;
        }
        Ok(n)
    })
    .await
    .map_err(|e| format!("会话线程异常退出：{e}"))?
}

/// 关闭会话：shutdown → exit → kill。
#[tauri::command]
pub async fn session_close(sessions: State<'_, Sessions>, session_id: String) -> Result<(), String> {
    let map = sessions.map.clone();
    let idle = sessions.idle.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let handle = {
            let mut map = map.lock().unwrap();
            map.remove(&session_id)
        };
        if let Some(h) = handle {
            if h.client.is_alive() {
                // 守护模式：不关闭进程，转入空闲池（下次打开同一输入秒开）
                let key = format!(
                    "{}|{}",
                    h.input,
                    h.target.clone().unwrap_or_else(|| "java".into())
                );
                {
                    let mut pool = idle.lock().unwrap();
                    pool.push(IdleSession {
                        key,
                        handle: h,
                        last_used: std::time::Instant::now(),
                    });
                }
                // reap_idle 内部含上限裁剪；在锁外调用避免重入死锁
                reap_idle(&idle);
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("关闭线程异常退出：{e}"))?
}

// ---------- 测试（仅 Unix；用 UnixStream 双工对驱动 mock 服务端） ----------

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::os::unix::net::UnixStream;

    /// read_frame / write_frame 往返
    #[test]
    fn frame_roundtrip() {
        let msg = json!({"jsonrpc": "2.0", "id": 7, "method": "x", "params": {"a": 1}});
        let mut buf = Vec::new();
        write_frame(&mut buf, &msg).unwrap();
        let got = read_frame(&mut Cursor::new(buf)).unwrap().unwrap();
        assert_eq!(got, msg);
    }

    fn mock_server(stream: UnixStream) {
        let mut w = stream.try_clone().unwrap();
        let mut r = BufReader::new(stream);
        while let Ok(Some(msg)) = read_frame(&mut r) {
            let id = msg.get("id").and_then(Value::as_i64);
            let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
            let reply = match (method, id) {
                ("initialize", Some(id)) => json!({"jsonrpc":"2.0","id":id,"result":{"capabilities":{}}}),
                ("dexrs/openProject", Some(id)) => {
                    json!({"jsonrpc":"2.0","id":id,"result":{"projectId":"p1","name":"demo.apk","inputKind":"single_file"}})
                }
                ("dexrs/listPackages", Some(id)) => json!({"jsonrpc":"2.0","id":id,"result":{"packages":[{"name":"com.example","classCount":3,"methodCount":30}]}}),
                ("dexrs/smali", Some(id)) => json!({"jsonrpc":"2.0","id":id,"result":{"text":".class public Lcom/example/Main;","format":"smali"}}),
                ("dexrs/references", Some(id)) => json!({"jsonrpc":"2.0","id":id,"result":{"items":[{"kind":"call","targetDescriptor":"Lcom/example/Main;->a()V","at":"0x0010"}],"total":1}}),
                ("shutdown", Some(id)) => json!({"jsonrpc":"2.0","id":id,"result":null}),
                (m, Some(id)) if !m.is_empty() => json!({"jsonrpc":"2.0","id":id,"result":null}),
                _ => continue, // 通知
            };
            if write_frame(&mut w, &reply).is_err() {
                break;
            }
        }
    }

    #[test]
    fn client_lifecycle_and_correlation() {
        let (client_stream, server_stream) = UnixStream::pair().unwrap();
        std::thread::spawn(move || mock_server(server_stream));
        let read_half = client_stream.try_clone().unwrap();
        let client = LspClient::spawn(read_half, client_stream);

        let init = client.request("initialize", json!({}), Duration::from_secs(5)).unwrap();
        assert!(init.get("capabilities").is_some());
        client.notify("initialized", json!({})).unwrap();

        let proj = client
            .request("dexrs/openProject", json!({"input": "/tmp/demo.apk"}), Duration::from_secs(5))
            .unwrap();
        assert_eq!(proj.get("projectId").and_then(Value::as_str), Some("p1"));
        assert_eq!(proj.get("inputKind").and_then(Value::as_str), Some("single_file"));

        // 并发请求 id 关联
        let client = Arc::new(client);
        let c1 = client.clone();
        let c2 = client.clone();
        let c3 = client.clone();
        let h1 = std::thread::spawn(move || c1.request("dexrs/listPackages", json!({}), Duration::from_secs(5)).unwrap());
        let h2 = std::thread::spawn(move || c2.request("dexrs/smali", json!({"descriptor":"Lcom/example/Main;"}), Duration::from_secs(5)).unwrap());
        let h3 = std::thread::spawn(move || c3.request("dexrs/references", json!({"target":"Lcom/example/Main;"}), Duration::from_secs(5)).unwrap());
        let pkgs = h1.join().unwrap();
        let smali = h2.join().unwrap();
        let refs = h3.join().unwrap();
        assert_eq!(pkgs["packages"][0]["name"], "com.example");
        assert!(smali["text"].as_str().unwrap().contains(".class"));
        assert_eq!(refs["items"][0]["kind"], "call");

        client.request("shutdown", Value::Null, Duration::from_secs(5)).unwrap();
    }
}
