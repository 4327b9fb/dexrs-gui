//! dexrs 子进程管理：流式转发输出、支持取消。

use crate::{CancelFlag, RunningTasks};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};

use crate::binary::resolve_binary;

#[derive(Serialize)]
pub struct RunOutcome {
    pub exit_code: Option<i32>,
    pub cancelled: bool,
    pub duration_ms: u64,
}

pub struct TaskHandle {
    pub child: Child,
    pub cancel: CancelFlag,
}

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn emit_line(app: &AppHandle, task_id: &str, stream: &str, line: String) {
    let _ = app.emit(
        "dexrs-output",
        serde_json::json!({ "task_id": task_id, "stream": stream, "line": line }),
    );
}

fn spawn_reader<R: std::io::Read + Send + 'static>(
    app: AppHandle,
    task_id: String,
    stream_name: &'static str,
    reader: R,
) {
    thread::spawn(move || {
        let lines = BufReader::new(reader).lines();
        for line in lines.map_while(Result::ok) {
            emit_line(&app, &task_id, stream_name, line);
        }
    });
}

#[tauri::command]
pub async fn run_dexrs(
    app: AppHandle,
    tasks: State<'_, RunningTasks>,
    task_id: String,
    args: Vec<String>,
    cwd: Option<String>,
) -> Result<RunOutcome, String> {
    // 整个 spawn + 等待循环都是阻塞操作，移入阻塞线程池，避免卡死主线程
    let map = tasks.tasks.clone();
    tauri::async_runtime::spawn_blocking(move || run_impl(app, map, task_id, args, cwd))
        .await
        .map_err(|e| format!("任务线程异常退出：{e}"))?
}

fn run_impl(
    app: AppHandle,
    map: Arc<Mutex<HashMap<String, TaskHandle>>>,
    task_id: String,
    args: Vec<String>,
    cwd: Option<String>,
) -> Result<RunOutcome, String> {
    let detection = resolve_binary(&app, None)?;
    let detection = detection
        .filter(|d| d.found)
        .ok_or("DEXRS_BIN_NOT_FOUND: dexrs binary not found")?;
    let bin = detection.path.ok_or("dexrs 路径为空")?;

    let mut cmd = Command::new(bin);
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    if let Some(dir) = cwd {
        if !dir.trim().is_empty() {
            cmd.current_dir(dir.trim());
        }
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 dexrs 失败：{e}"))?;

    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    spawn_reader(app.clone(), task_id.clone(), "stdout", stdout);
    spawn_reader(app.clone(), task_id.clone(), "stderr", stderr);

    let cancel = Arc::new(AtomicBool::new(false));
    map.lock().unwrap().insert(
        task_id.clone(),
        TaskHandle {
            child,
            cancel: CancelFlag(cancel.clone()),
        },
    );

    let t0 = Instant::now();
    let mut exit_code: Option<i32> = None;
    let mut done = false;

    loop {
        if cancel.load(Ordering::SeqCst) {
            cancelled_kill(&map, &task_id);
        }
        {
            let mut map = map.lock().unwrap();
            match map.get_mut(&task_id) {
                Some(h) => {
                    if let Ok(Some(status)) = h.child.try_wait() {
                        exit_code = status.code();
                        map.remove(&task_id);
                        done = true;
                    }
                }
                None => {
                    done = true;
                }
            }
        }
        if done {
            break;
        }
        thread::sleep(Duration::from_millis(150));
    }

    let cancelled = cancel.load(Ordering::SeqCst);
    Ok(RunOutcome {
        exit_code,
        cancelled,
        duration_ms: t0.elapsed().as_millis() as u64,
    })
}

fn cancelled_kill(
    map: &Arc<Mutex<HashMap<String, TaskHandle>>>,
    task_id: &str,
) {
    let mut map = map.lock().unwrap();
    if let Some(h) = map.get_mut(task_id) {
        let _ = h.child.kill();
    }
}

#[tauri::command]
pub async fn cancel_dexrs(
    tasks: State<'_, RunningTasks>,
    task_id: String,
) -> Result<(), String> {
    let map = tasks.tasks.clone();
    tauri::async_runtime::spawn_blocking(move || cancel_impl(&map, &task_id))
        .await
        .map_err(|e| format!("取消线程异常退出：{e}"))?
}

fn cancel_impl(
    map: &Arc<Mutex<HashMap<String, TaskHandle>>>,
    task_id: &str,
) -> Result<(), String> {
    let mut map = map.lock().unwrap();
    if let Some(h) = map.get_mut(task_id) {
        h.cancel.0.store(true, Ordering::SeqCst);
        let _ = h.child.kill();
        Ok(())
    } else {
        Err(format!("任务 {task_id} 不存在或已结束"))
    }
}
