/**
 * Tauri 后端命令的调用封装与事件类型。
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface Detection {
  found: boolean;
  path: string | null;
  version: string | null;
  source: "custom" | "app" | "path" | "none";
}

export interface RunOutcome {
  exit_code: number | null;
  cancelled: boolean;
  duration_ms: number;
}

export interface OutputEvent {
  task_id: string;
  stream: "stdout" | "stderr";
  line: string;
}

export type DownloadPhase =
  | "resolve"
  | "download"
  | "verify"
  | "extract"
  | "done"
  | "error";

export interface DownloadEvent {
  phase: DownloadPhase;
  message: string;
  received?: number;
  total?: number;
}

export interface Settings {
  dexrs_path?: string;
  gh_proxy?: string;
}

export function detectDexrs(custom?: string | null): Promise<Detection> {
  return invoke("detect_dexrs", { custom: custom ?? null });
}

export function runDexrs(
  taskId: string,
  args: string[],
  cwd?: string | null,
): Promise<RunOutcome> {
  return invoke("run_dexrs", { taskId, args, cwd: cwd ?? null });
}

export interface UpdateInfo {
  current: string | null;
  latest_tag: string;
  update_available: boolean;
  notes: string | null;
}

export function checkDexrsUpdate(custom?: string | null): Promise<UpdateInfo> {
  return invoke("check_dexrs_update", { custom: custom ?? null });
}

export function cancelDexrs(taskId: string): Promise<void> {
  return invoke("cancel_dexrs", { taskId });
}

export function downloadDexrs(): Promise<Detection> {
  return invoke("download_dexrs");
}

export function cancelDownload(): Promise<void> {
  return invoke("cancel_download");
}

export function testGhProxy(proxy: string): Promise<string> {
  return invoke("test_gh_proxy", { proxy });
}

export function getSettings(): Promise<Settings> {
  return invoke("get_settings");
}

export function setSettings(settings: Settings): Promise<void> {
  return invoke("set_settings", { settings });
}

export function onDexrsOutput(cb: (e: OutputEvent) => void): Promise<UnlistenFn> {
  return listen<OutputEvent>("dexrs-output", (ev) => cb(ev.payload));
}

export function onDexrsDownload(cb: (e: DownloadEvent) => void): Promise<UnlistenFn> {
  return listen<DownloadEvent>("dexrs-download", (ev) => cb(ev.payload));
}

export interface McpStatus {
  running: boolean;
  port: number;
  input: string;
  token: string | null;
}

export interface McpStartInfo {
  port: number;
  config_http: string;
  config_stdio: string;
  status: McpStatus;
}

export function mcpStart(input: string, port: number, token?: string | null): Promise<McpStartInfo> {
  return invoke("mcp_start", { input, port, token: token || null });
}

export function mcpStop(): Promise<void> {
  return invoke("mcp_stop");
}

export function mcpStatus(): Promise<McpStatus> {
  return invoke("mcp_status");
}
