mod artifacts;
mod binary;
mod browser;
mod session;
mod mcp;
mod settings;
mod tasks;

use std::collections::HashMap;
use std::sync::{Arc, atomic::AtomicBool, Mutex};

use session::Sessions;
use tasks::TaskHandle;

#[derive(Default)]
pub struct RunningTasks {
    /// Arc 化以便 async 命令把所有权移入 spawn_blocking 闭包
    pub tasks: Arc<Mutex<HashMap<String, TaskHandle>>>,
}

/// 共享的取消标记：run 线程轮询，cancel 命令置位并 kill 子进程。
pub struct CancelFlag(pub Arc<AtomicBool>);

/// dexrs 二进制下载任务的取消标记（下载在阻塞线程中执行）。
#[derive(Default)]
pub struct DownloadCancel(pub Arc<AtomicBool>);

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(RunningTasks::default())
        .manage(Sessions::default())
        .manage(DownloadCancel::default())
        .manage(mcp::McpState::default())
        .invoke_handler(tauri::generate_handler![
            settings::get_settings,
            settings::set_settings,
            binary::detect_dexrs,
            binary::download_dexrs,
            binary::cancel_download,
            binary::test_gh_proxy,
            browser::list_source_tree,
            browser::read_source_file,
            tasks::run_dexrs,
            tasks::cancel_dexrs,
            session::session_open,
            session::session_request,
            session::session_notify,
            session::session_close,
            artifacts::save_eval_artifact,
            binary::check_dexrs_update,
            binary::app_data_dir,
            session::session_close_all,
            mcp::mcp_start,
            mcp::mcp_stop,
            mcp::mcp_status,
            artifacts::save_eval_script,
            artifacts::script_supported,
        ])
        .run(tauri::generate_context!())
        .expect("error while running dexrs-gui");
}
