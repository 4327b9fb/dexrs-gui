/**
 * Dexrs GUI 主逻辑：任务向导（选文件 → 选命令 → 参数 → 执行）+ 设置 + 最近任务 + 多语言。
 */

import { open } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { wireBrowser, openLastIfAny, openOutputDir, openSessionInput, pickAndLoad, hasActiveSession, sessionStatusText, paletteSymbolSearch, openSessionClass, lspRequest } from "./browser";
import { notify } from "./toast";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  COMMANDS,
  commandName,
  buildArgs,
  argsToShell,
  type CommandDef,
  type ParamValues,
} from "./commands";
import {
  detectDexrs,
  checkDexrsUpdate,
  mcpStart,
  mcpStatus,
  mcpStop,
  runDexrs,
  cancelDexrs,
  downloadDexrs,
  cancelDownload,
  testGhProxy,
  getSettings,
  setSettings,
  onDexrsOutput,
  onDexrsDownload,
  type Detection,
  type DownloadEvent,
} from "./api";
import { t, applyI18n, setLang, getLang, LANGUAGES, type Lang } from "./i18n";

// ---------- DOM helpers ----------
function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el as T;
}
function show(el: HTMLElement, on = true): void {
  el.classList.toggle("hidden", !on);
}
type ViewId = "home" | "overview" | "wizard" | "browser" | "agent";
let refreshMcpHook: () => Promise<void> = async () => {};
let renderOverviewHook: () => Promise<void> = async () => {};
function switchView(view: ViewId): void {
  show($<HTMLElement>("home-view"), view === "home");
  show($<HTMLElement>("overview-view"), view === "overview");
  show($<HTMLElement>("wizard"), view === "wizard");
  show($<HTMLElement>("browser-view"), view === "browser");
  show($<HTMLElement>("agent-view"), view === "agent");
  for (const id of ["rail-home", "rail-overview", "rail-wizard", "rail-browser", "rail-agent"]) {
    el(id).classList.toggle("active", id === `rail-${view}`);
  }
  if (view === "home") renderHome();
  if (view === "overview") void renderOverviewHook();
  if (view === "agent") void refreshMcpHook();
}
function el(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e;
}

function fmtMB(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}
function nowStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------- state ----------
interface RecentTask {
  id: string;
  time: string;
  file: string;
  cmdId: string;
  values: ParamValues;
  outputDir: string;
  extra: string;
  status: "success" | "fail" | "cancelled";
  exitCode: number | null;
  outputDirUsed: string | null;
}

const RECENT_KEY = "dexrs-gui.recent";

const state = {
  file: "",
  cmdId: "",
  values: {} as ParamValues,
  outputDir: "",
  extra: "",
  running: false,
  currentTaskId: "",
  currentOutputDir: "" as string | null,
};

let settings: { dexrs_path?: string; gh_proxy?: string } = {};
let unlistenOutput: (() => void) | null = null;
let lastDetection: Detection | null = null;

// ---------- theme ----------
type ThemePref = "auto" | "light" | "dark";
const THEME_KEY = "dexrs-gui.theme";
let themePref: ThemePref = "auto";
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

function resolvedTheme(): "light" | "dark" {
  if (themePref === "auto") return darkQuery.matches ? "dark" : "light";
  return themePref;
}
function applyTheme(): void {
  document.documentElement.dataset.theme = resolvedTheme();
}
function setThemePref(pref: ThemePref): void {
  themePref = pref;
  try {
    localStorage.setItem(THEME_KEY, pref);
  } catch {
    /* ignore */
  }
  applyTheme();
}
function loadThemePref(): ThemePref {
  try {
    const saved = localStorage.getItem(THEME_KEY) as ThemePref | null;
    if (saved === "auto" || saved === "light" || saved === "dark") return saved;
  } catch {
    /* ignore */
  }
  return "auto";
}
function renderThemeSelect(): void {
  const sel = $<HTMLSelectElement>("theme-select");
  sel.value = themePref;
  for (const opt of sel.options) {
    opt.textContent = t(`theme.${opt.value}`);
  }
}

// ---------- recent tasks ----------
function loadRecent(): RecentTask[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RecentTask[]) : [];
  } catch {
    return [];
  }
}
function pushRecent(task: RecentTask): void {
  const list = loadRecent();
  list.unshift(task);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 30)));
  renderRecent();
}
// ---------- 首页 ----------
function renderHome(): void {
  renderHomeRecent();
  renderHomeStatus();
}

function homeStatusMark(s: RecentTask["status"]): string {
  if (s === "success") return t("recent.success");
  if (s === "cancelled") return t("recent.cancelled");
  return t("recent.fail");
}

function renderHomeRecent(): void {
  const box = $<HTMLElement>("home-recent-list");
  const empty = $<HTMLElement>("home-empty");
  const f = ($<HTMLInputElement>("home-filter").value || "").trim().toLowerCase();
  const list = loadRecent().filter((task) => {
    if (!f) return true;
    const hay = `${task.file} ${task.cmdId}`.toLowerCase();
    return hay.includes(f);
  });
  box.innerHTML = "";
  const anyTask = loadRecent().length > 0;
  show(empty, list.length === 0);
  if (!anyTask) {
    // 完全空态：提示文案 + 虚线框
    empty.textContent = t("home.empty");
    return;
  }
  for (const task of list) {
    const row = document.createElement("div");
    row.className = "rrow";
    const ic = document.createElement("span");
    ic.className = "ic";
    ic.textContent = task.status === "success" ? "📦" : task.status === "fail" ? "❌" : "⚙️";
    const t = document.createElement("div");
    t.className = "rt";
    const b = document.createElement("b");
    b.textContent = task.file.split(/[\\/]/).pop() ?? task.file;
    const sub = document.createElement("span");
    sub.textContent = `${task.cmdId} · ${task.outputDirUsed ?? task.outputDir ?? ""}`;
    t.append(b, sub);
    const tags = document.createElement("div");
    tags.className = "rtags";
    const st = document.createElement("span");
    st.className = `hst ${task.status === "success" ? "ok" : task.status === "fail" ? "fail" : "cancel"}`;
    st.textContent = homeStatusMark(task.status);
    tags.append(st);
    const time = document.createElement("span");
    time.className = "htime";
    time.textContent = task.time;
    row.append(ic, t, tags, time);
    row.title = `${task.file}\n${task.time} · ${homeStatusMark(task.status)}`;
    row.addEventListener("click", () => {
      state.file = task.file;
      state.cmdId = task.cmdId;
      state.values = task.values ?? {};
      state.outputDir = task.outputDir ?? "";
      state.extra = task.extra ?? "";
      renderFile();
      renderCommands();
      renderParamForm();
      switchView("wizard");
    });
    box.appendChild(row);
  }
}

async function fetchOverview(): Promise<Record<string, unknown> | null> {
  try {
    const res = await lspRequest<{ manifest?: Record<string, unknown> }>("dexrs/manifest", {}, 60_000);
    return res.manifest ?? null;
  } catch {
    return null;
  }
}

async function renderOverview(): Promise<void> {
  const empty = $<HTMLElement>("ov-empty");
  const body = $<HTMLElement>("ov-body");
  const has = hasActiveSession();
  show(empty, !has);
  show(body, has);
  $<HTMLElement>("rail-overview").hidden = !has;
  if (!has) return;
  const m = await fetchOverview();
  const rec = m ?? {};
  const pkg = String(rec["package"] ?? rec["pkg"] ?? sessionStatusText() ?? "?");
  $<HTMLElement>("ov-pkg").textContent = `📦 ${pkg}`;
  $<HTMLElement>("ov-version").textContent = `${rec["versionName"] ?? rec["version_name"] ?? "?"} (${rec["versionCode"] ?? rec["version_code"] ?? "?"})`;
  $<HTMLElement>("ov-sdk").textContent = `min ${rec["minSdk"] ?? "?"} · target ${rec["targetSdk"] ?? "?"}`;
  const perms = (rec["permissions"] ?? rec["usesPermissions"]) as string[] | undefined;
  $<HTMLElement>("ov-perms").textContent = String(perms?.length ?? 0);
  const comps = (rec["components"] ?? []) as { name?: string; kind?: string; exported?: boolean }[];
  $<HTMLElement>("ov-comps").textContent = String(comps.length);
  const exp = comps.filter((c) => c.exported);
  const expBox = $<HTMLElement>("ov-exported");
  expBox.innerHTML = exp.length
    ? exp.map((c) => `<div class="ov-exp-row">${c.kind ? `<span class="xref-kind">${c.kind}</span>` : ""}${c.name ?? "?"}</div>`).join("")
    : `<div class="ov-exp-row" style="color:var(--faint)">—</div>`;
}

function renderHomeStatus(): void {
  // dexrs 状态：胶囊 + 横幅
  const d = lastDetection;
  const sbDexrs = $<HTMLElement>("sb-dexrs");
  const banner = $<HTMLElement>("no-dexrs-banner");
  if (!d) {
    sbDexrs.innerHTML = `<i class="sb-dot off"></i>${t("bin.detecting")}`;
    show(banner, false);
    return;
  }
  if (d.found) {
    const { text } = binStatusText(d);
    sbDexrs.innerHTML = `<i class="sb-dot up"></i>${text}`;
    show(banner, false);
  } else {
    sbDexrs.innerHTML = `<i class="sb-dot warn2"></i>dexrs ${t("bin.notfound")}`;
    show(banner, true);
  }
  // 会话状态
  const sbSess = $<HTMLElement>("sb-session");
  sbSess.innerHTML = hasActiveSession()
    ? `<i class="sb-dot up"></i>${t("home.sessionAlive", { n: sessionStatusText() ?? "" })}`
    : `<i class="sb-dot off"></i>${t("home.sessionNone")}`;
  $<HTMLElement>("sb-msg").textContent = d.found ? t("home.statusBar.ready") : t("home.statusBar.waitEnv");
}

function statusMark(s: RecentTask["status"]): string {
  if (s === "success") return t("recent.success");
  if (s === "cancelled") return t("recent.cancelled");
  return t("recent.fail");
}
function renderRecent(): void {
  const ul = $<HTMLUListElement>("recent");
  const empty = $<HTMLElement>("recent-empty");
  ul.innerHTML = "";
  const list = loadRecent();
  show(empty, list.length === 0);
  for (const task of list) {
    const li = document.createElement("li");
    const cmd = document.createElement("div");
    cmd.className = "r-cmd";
    cmd.textContent = task.cmdId;
    const file = document.createElement("div");
    file.className = "r-file";
    file.textContent = task.file.split(/[\\/]/).pop() ?? task.file;
    const meta = document.createElement("div");
    meta.className = "r-meta";
    meta.textContent = `${task.time} · ${statusMark(task.status)}`;
    li.append(cmd, file, meta);
    li.title = `${task.file}\n${task.time}`;
    li.addEventListener("click", () => {
      state.file = task.file;
      state.cmdId = task.cmdId;
      state.values = task.values ?? {};
      state.outputDir = task.outputDir ?? "";
      state.extra = task.extra ?? "";
      renderFile();
      renderCommands();
      renderParamForm();
      $<HTMLTextAreaElement>("extra-args").value = task.extra ?? "";
      show($<HTMLElement>("analysis-batch"), true);
      renderCmdline();
    });
    ul.appendChild(li);
  }
}

// ---------- binary status ----------
function binStatusText(d: Detection): { text: string; cls: string } {
  if (!d.found) return { text: t("bin.notfound"), cls: "error" };
  const src = t(`src.${d.source}`);
  return { text: t("bin.ok", { v: d.version ?? "?", src }), cls: "ok" };
}

function renderBinStatus(): void {
  if (!lastDetection) return;
  const el = $<HTMLElement>("bin-status");
  const { text, cls } = binStatusText(lastDetection);
  el.className = `bin-status ${cls}`;
  el.textContent = text;
  renderHomeStatus();
}

async function refreshBinStatus(custom?: string | null): Promise<Detection> {
  const el = $<HTMLElement>("bin-status");
  el.className = "bin-status unknown";
  el.textContent = t("bin.detecting");
  const d = await detectDexrs(custom ?? settings.dexrs_path ?? null);
  lastDetection = d;
  renderBinStatus();
  return d;
}

// ---------- 输入与路径 ----------
function renderFile(): void {
  const file = state.file.trim();
  show($<HTMLElement>("dropzone-empty"), file === "");
  show($<HTMLElement>("dropzone-file"), file !== "");
  $<HTMLButtonElement>("btn-analyze-session").disabled = file === "";
  $<HTMLButtonElement>("btn-toggle-batch").disabled = file === "";
}

function renderCommands(): void {
  const grid = $<HTMLElement>("command-grid");
  grid.innerHTML = "";
  for (const c of COMMANDS) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "command-card";
    if (c.id === state.cmdId) card.classList.add("selected");
    const name = document.createElement("div");
    name.className = "cmd-name";
    name.textContent = commandName(c);
    const desc = document.createElement("div");
    desc.className = "cmd-desc";
    desc.textContent = t(c.descKey);
    card.append(name, desc);
    card.addEventListener("click", () => {
      state.cmdId = c.id;
      state.values = {};
      state.outputDir = "";
      for (const el of grid.querySelectorAll(".command-card")) el.classList.remove("selected");
      card.classList.add("selected");
      renderParamForm();
      renderCmdline();
    });
    grid.appendChild(card);
  }
}

function commandDef(): CommandDef | null {
  return COMMANDS.find((c) => c.id === state.cmdId) ?? null;
}

function renderParamForm(): void {
  const cmd = commandDef();
  const form = $<HTMLElement>("param-form");
  form.innerHTML = "";
  if (!cmd) return;

  for (const f of cmd.fields) {
    const wrap = document.createElement("div");
    const label = document.createElement("label");
    label.className = "field-label";
    label.htmlFor = `f-${f.key}`;
    label.textContent = t(f.labelKey);
    wrap.appendChild(label);

    if (f.type === "text") {
      const input = document.createElement("input");
      input.type = "text";
      input.id = `f-${f.key}`;
      input.placeholder = f.placeholderKey ? t(f.placeholderKey) : "";
      const v = state.values[f.key];
      if (typeof v === "string") input.value = v;
      input.addEventListener("input", () => {
        state.values[f.key] = input.value;
      });
      wrap.appendChild(input);
    } else if (f.type === "select") {
      const sel = document.createElement("select");
      sel.id = `f-${f.key}`;
      for (const [value, labelKey] of f.options ?? []) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = labelKey === "off" || labelKey === "auto" || labelKey === "all" ? labelKey : t(labelKey);
        sel.appendChild(opt);
      }
      const v = state.values[f.key];
      if (typeof v === "string" && v !== "") sel.value = v;
      sel.addEventListener("change", () => {
        state.values[f.key] = sel.value;
      });
      wrap.appendChild(sel);
    } else if (f.type === "toggle") {
      wrap.removeChild(label);
      const row = document.createElement("label");
      row.className = "toggle-row";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.id = `f-${f.key}`;
      cb.checked = state.values[f.key] === true;
      cb.addEventListener("change", () => {
        state.values[f.key] = cb.checked;
      });
      row.appendChild(cb);
      const span = document.createElement("span");
      span.textContent = t(f.labelKey);
      row.appendChild(span);
      wrap.appendChild(row);
    } else if (f.type === "textarea") {
      const ta = document.createElement("textarea");
      ta.id = `f-${f.key}`;
      ta.rows = 4;
      ta.placeholder = f.placeholderKey ? t(f.placeholderKey) : "";
      ta.className = "mono";
      const v = state.values[f.key];
      if (typeof v === "string") ta.value = v;
      ta.addEventListener("input", () => {
        state.values[f.key] = ta.value;
      });
      wrap.appendChild(ta);
    }
    if (f.hintKey) {
      const h = document.createElement("p");
      h.className = "hint";
      h.textContent = t(f.hintKey);
      wrap.appendChild(h);
    }
    form.appendChild(wrap);
  }

  if (cmd.outputArg) {
    const wrap = document.createElement("div");
    const label = document.createElement("label");
    label.className = "field-label";
    label.htmlFor = "f-output";
    label.textContent = t("form.outputLabel");
    wrap.appendChild(label);
    const row = document.createElement("div");
    row.className = "path-row";
    const input = document.createElement("input");
    input.type = "text";
    input.id = "f-output";
    input.placeholder = t("form.outputPlaceholder");
    input.value = state.outputDir;
    input.addEventListener("input", () => {
      state.outputDir = input.value;
    });
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ghost-btn";
    btn.textContent = t("form.pick");
    btn.addEventListener("click", async () => {
      const dir = await open({ directory: true, multiple: false });
      if (typeof dir === "string") {
        state.outputDir = dir;
        input.value = dir;
      }
    });
    row.append(input, btn);
    wrap.appendChild(row);
    form.appendChild(wrap);
  }
}

function renderCmdline(): void {
  const cmd = commandDef();
  const extra = $<HTMLTextAreaElement>("extra-args").value.trim();
  state.extra = extra;
  const el = $<HTMLElement>("cmdline");
  if (!cmd) {
    el.textContent = "";
    return;
  }
  const args = buildArgs(cmd, state.file, state.outputDir, state.values, state.extra);
  el.textContent = argsToShell("dexrs", args);
}

// ---------- run ----------
function appendLog(stream: "stdout" | "stderr", line: string): void {
  const log = $<HTMLPreElement>("run-log");
  const span = document.createElement("span");
  if (stream === "stderr") span.className = "err";
  span.textContent = line + "\n";
  log.appendChild(span);
  log.scrollTop = log.scrollHeight;
}

async function startRun(): Promise<void> {
  const cmd = commandDef();
  if (!cmd || state.running) return;
  state.extra = $<HTMLTextAreaElement>("extra-args").value.trim();
  const args = buildArgs(cmd, state.file, state.outputDir, state.values, state.extra);

  const taskId = `t-${Date.now()}`;
  state.currentTaskId = taskId;
  state.currentOutputDir = cmd.outputArg && state.outputDir ? state.outputDir : null;
  state.running = true;

  show($<HTMLElement>("run-result"), false);
  $<HTMLPreElement>("run-log").innerHTML = "";
  $<HTMLElement>("run-status").textContent = t("run.running");
  $<HTMLButtonElement>("btn-run").disabled = true;
  show($<HTMLElement>("btn-cancel"), true);

  try {
    const outcome = await runDexrs(taskId, args, null);
    const dur = (outcome.duration_ms / 1000).toFixed(1);
    const ok = outcome.exit_code === 0 && !outcome.cancelled;
    $<HTMLElement>("run-status").textContent = "";
    const result = $<HTMLElement>("run-result");
    result.className = `run-result ${ok ? "success" : "fail"}`;
    const summary = outcome.cancelled
      ? t("run.done")
      : ok
        ? t("run.success", { s: dur })
        : t("run.fail", { code: outcome.exit_code ?? "?", s: dur });
    result.textContent = summary;
    show(result, true);

    if (ok && state.currentOutputDir) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "ghost-btn small";
      openBtn.textContent = t("run.openOut");
      openBtn.addEventListener("click", () => {
        void openPath(state.currentOutputDir as string);
      });
      result.appendChild(openBtn);

      const browseBtn = document.createElement("button");
      browseBtn.type = "button";
      browseBtn.className = "ghost-btn small";
      browseBtn.textContent = t("browser.openInBrowser");
      browseBtn.addEventListener("click", () => {
        void openOutputDir(state.currentOutputDir as string);
      });
      result.appendChild(browseBtn);
    }
    if (!ok) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "ghost-btn small";
      copyBtn.textContent = t("run.copyLog");
      copyBtn.addEventListener("click", () => {
        void navigator.clipboard.writeText($<HTMLPreElement>("run-log").textContent ?? "");
      });
      result.appendChild(copyBtn);
    }
    pushRecent({
      id: taskId,
      time: nowStr(),
      file: state.file,
      cmdId: cmd.id,
      values: { ...state.values },
      outputDir: state.outputDir,
      extra: state.extra,
      status: outcome.cancelled ? "cancelled" : ok ? "success" : "fail",
      exitCode: outcome.exit_code,
      outputDirUsed: state.currentOutputDir,
    });
  } catch (err) {
    $<HTMLElement>("run-status").textContent = "";
    const result = $<HTMLElement>("run-result");
    result.className = "run-result fail";
    const msg = String(err);
    result.textContent = msg.startsWith("DEXRS_BIN_NOT_FOUND") ? t("run.nobin") : `${t("run.failRaw")} ${msg}`;
    show(result, true);
  } finally {
    state.running = false;
    state.currentTaskId = "";
    $<HTMLButtonElement>("btn-run").disabled = false;
    show($<HTMLElement>("btn-cancel"), false);
  }
}

// ---------- settings ----------
async function openSettings(): Promise<void> {
  $<HTMLInputElement>("input-dexrs-path").value = settings.dexrs_path ?? "";
  $<HTMLInputElement>("input-gh-proxy").value = settings.gh_proxy ?? "";
  $<HTMLElement>("detect-result").textContent = "";
  show($<HTMLElement>("settings-modal"), true);
}

async function doDetect(): Promise<void> {
  const out = $<HTMLElement>("detect-result");
  out.textContent = t("settings.detecting");
  try {
    const custom = $<HTMLInputElement>("input-dexrs-path").value.trim();
    const d = await detectDexrs(custom || null);
    lastDetection = d;
    out.textContent = d.found
      ? t("settings.found", {
          path: d.path ?? "",
          ver: d.version ?? "?",
          src: t(`src.${d.source}`),
        })
      : t("settings.notfound");
    renderBinStatus();
  } catch (err) {
    out.textContent = t("settings.detectfail", { err: String(err) });
  }
}

async function doDownload(): Promise<void> {
  const bar = $<HTMLElement>("dl-bar");
  const phaseEl = $<HTMLElement>("dl-phase");
  const pctEl = $<HTMLElement>("dl-pct");
  const label = $<HTMLElement>("dl-label");
  const out = $<HTMLElement>("detect-result");
  const cancelBtn = $<HTMLButtonElement>("btn-cancel-download");

  show($<HTMLElement>("download-modal"), true);
  show($<HTMLElement>("settings-modal"), false);
  bar.style.width = "0%";
  phaseEl.textContent = t("dl.phase.resolve");
  pctEl.textContent = "";
  label.textContent = "";
  cancelBtn.disabled = false;

  try {
    const d = await downloadDexrs();
    lastDetection = d;
    bar.style.width = "100%";
    phaseEl.textContent = t("dl.phase.done");
    show($<HTMLElement>("download-modal"), false);
    out.textContent = d.found
      ? t("settings.dlOk", { path: d.path ?? "", ver: d.version ?? "?" })
      : t("settings.dlNoBin");
    renderBinStatus();
  } catch (err) {
    show($<HTMLElement>("download-modal"), false);
    if (String(err).includes("DOWNLOAD_CANCELLED")) {
      out.textContent = t("dl.cancelled");
    } else {
      out.textContent = t("settings.dlfail", { err: String(err) });
    }
  } finally {
    cancelBtn.disabled = false;
  }
}

function updateDownloadProgress(e: DownloadEvent): void {
  const bar = $<HTMLElement>("dl-bar");
  const phaseEl = $<HTMLElement>("dl-phase");
  const pctEl = $<HTMLElement>("dl-pct");
  const label = $<HTMLElement>("dl-label");

  if (e.phase === "download") {
    const got = fmtMB(e.received ?? 0);
    if (e.total && e.total > 0) {
      const pct = Math.min(100, ((e.received ?? 0) * 100) / e.total);
      bar.style.width = `${pct.toFixed(1)}%`;
      pctEl.textContent = `${pct.toFixed(0)}%`;
      phaseEl.textContent = t("dl.phase.download", {
        pct: "",
        got,
        total: fmtMB(e.total),
      });
    } else {
      bar.style.width = "40%";
      pctEl.textContent = "";
      phaseEl.textContent = t("dl.phase.downloadInd", { got });
    }
    label.textContent = "";
    return;
  }
  // 非 download 阶段：不确定进度，用阶段文案
  if (e.phase === "resolve") phaseEl.textContent = t("dl.phase.resolve");
  else if (e.phase === "verify") phaseEl.textContent = t("dl.phase.verify");
  else if (e.phase === "extract") phaseEl.textContent = t("dl.phase.extract");
  else if (e.phase === "done") phaseEl.textContent = t("dl.phase.done");
  pctEl.textContent = "";
  if (e.message) label.textContent = e.message;
}

async function saveSettings(): Promise<void> {
  const path = $<HTMLInputElement>("input-dexrs-path").value.trim();
  const proxy = $<HTMLInputElement>("input-gh-proxy").value.trim();
  settings = { dexrs_path: path || undefined, gh_proxy: proxy || undefined };
  await setSettings(settings);
  await refreshBinStatus();
  show($<HTMLElement>("settings-modal"), false);
}

async function doTestProxy(): Promise<void> {
  const out = $<HTMLElement>("detect-result");
  const proxy = $<HTMLInputElement>("input-gh-proxy").value.trim();
  out.textContent = t("settings.detecting");
  try {
    const tag = await testGhProxy(proxy);
    out.textContent = t("settings.proxyOk", { tag });
  } catch (err) {
    out.textContent = t("settings.proxyFail", { err: String(err) });
  }
}

// ---------- 命令面板 ----------
interface PalItem {
  group: string;
  ic: string;
  label: string;
  hint?: string;
  run: () => void;
}

let palSel = 0;
let palItems: PalItem[] = [];

function staticPaletteCommands(): PalItem[] {
  const mk = (group: string, ic: string, label: string, hint: string, run: () => void): PalItem => ({ group, ic, label, hint, run });
  return [
    mk("视图", "🏠", t("view.home"), "", () => switchView("home")),
    mk("视图", "⚙️", t("view.wizard"), "", () => switchView("wizard")),
    mk("视图", "📄", t("view.browser"), "", () => switchView("browser")),
    mk("视图", "🤖", t("view.agent"), "MCP", () => switchView("agent")),
    mk("操作", "▶", t("eval.title"), "eval", () => {
      switchView("browser");
      document.dispatchEvent(new CustomEvent("dexrs-gui:open-eval"));
    }),
    mk("操作", "🕘", t("home.recent"), "", () => show($<HTMLElement>("recent-modal"), true)),
    mk("操作", "⬇", t("dl.title"), "dexrs", () => void doDownload()),
    mk("操作", "⚙", t("settings"), "", () => void openSettings()),
    mk("应用", "◐", t("theme.dark") + " / " + t("theme.light"), "", () => {
      setThemePref(resolvedTheme() === "dark" ? "light" : "dark");
    }),
  ];
}

function palRender(q: string): void {
  const list = $<HTMLElement>("palette-list");
  const query = q.trim().toLowerCase();
  palItems = [];
  if (!query) {
    // 空态：视图 + 常用操作
    palItems = staticPaletteCommands();
    list.innerHTML =
      `<div class="pal-group">${t("palette.group.views")}</div>` +
      palItems.slice(0, 4).map((c, i) => palItemHtml(c, i)).join("") +
      `<div class="pal-group">${t("palette.group.actions")}</div>` +
      palItems.slice(4).map((c, i) => palItemHtml(c, i + 4)).join("");
    palSel = 0;
    palUpdateSel();
    return;
  }
  const words = query.split(/\s+/);
  let html = "";
  // 1) 命令匹配
  const cmdHits = staticPaletteCommands().filter((c) =>
    words.every((w) => c.label.toLowerCase().includes(w) || c.group.toLowerCase().includes(w)),
  );
  // 2) 符号搜索（会话内 + 查询像标识符）
  if (hasActiveSession() && /^[\w.$/]+$/i.test(query)) {
    void paletteSymbolSearch(query).then((syms) => {
      if (syms.length === 0 || $<HTMLInputElement>("palette-input").value.trim().toLowerCase() !== query) return;
      const symHtml =
        `<div class="pal-group">${t("palette.group.classes")}</div>` +
        syms
          .map((sy, i) => {
            const idx = cmdHits.length + i;
            palItems[cmdHits.length + i] = {
              group: t("palette.group.classes"),
              ic: "🅒",
              label: sy.descriptor,
              hint: "↩",
              run: () => void openSessionClass(sy.descriptor),
            };
            return palItemHtml(palItems[cmdHits.length + i], idx);
          })
          .join("");
      const old = list.querySelector("[data-syms]");
      if (old) old.remove();
      list.insertAdjacentHTML("beforeend", `<div data-syms>${symHtml}</div>`);
      if (palSel >= palItems.length) palSel = 0;
      palUpdateSel();
    });
  }
  if (cmdHits.length > 0) {
    palItems = cmdHits;
    html = `<div class="pal-group">${t("palette.group.commands")}</div>` + cmdHits.map((c, i) => palItemHtml(c, i)).join("");
  } else {
    palItems = [];
    html = `<div class="pal-empty">${t("palette.noMatch", { q })}<br/><span style="font-size:11.5px">${t("palette.noMatchHint")}</span></div>`;
  }
  list.innerHTML = html;
  palSel = palItems.length ? 0 : -1;
  palUpdateSel();
}

function palItemHtml(c: PalItem, i: number): string {
  return `<div class="pal-item" data-i="${i}"><span class="pal-ic">${c.ic}</span><span>${c.label}</span>${c.hint ? `<span class="pal-hint">${c.hint}</span>` : ""}</div>`;
}

function palUpdateSel(): void {
  const items = [...document.querySelectorAll("#palette-list .pal-item")];
  items.forEach((x) => x.classList.remove("sel"));
  if (palSel >= 0 && items[palSel]) items[palSel].classList.add("sel");
  items[palSel]?.scrollIntoView({ block: "nearest" });
}

function palExec(i: number): void {
  const it = palItems[i];
  if (!it) return;
  paletteClose();
  it.run();
}

function paletteOpen(): void {
  show($<HTMLElement>("palette-backdrop"), true);
  const inp = $<HTMLInputElement>("palette-input");
  inp.value = "";
  palRender("");
  inp.focus();
}

function paletteClose(): void {
  show($<HTMLElement>("palette-backdrop"), false);
}

function paletteIsOpen(): boolean {
  return !$<HTMLElement>("palette-backdrop").classList.contains("hidden");
}

function wirePalette(): void {
  $<HTMLInputElement>("palette-input").addEventListener("input", (e) =>
    palRender((e.target as HTMLInputElement).value),
  );
  $<HTMLElement>("palette-backdrop").addEventListener("click", (e) => {
    if ((e.target as HTMLElement).id === "palette-backdrop") paletteClose();
  });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (paletteIsOpen()) paletteClose();
      else paletteOpen();
      return;
    }
    if (!paletteIsOpen()) return;
    const items = [...document.querySelectorAll("#palette-list .pal-item")];
    if (e.key === "Escape") {
      paletteClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      palSel = Math.min(palSel + 1, items.length - 1);
      palUpdateSel();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      palSel = Math.max(palSel - 1, 0);
      palUpdateSel();
    } else if (e.key === "Enter" && palSel >= 0) {
      e.preventDefault();
      palExec(palSel);
    }
  });
  // 点击项执行
  $<HTMLElement>("palette-list").addEventListener("click", (e) => {
    const it = (e.target as HTMLElement).closest<HTMLElement>(".pal-item");
    if (it) palExec(Number(it.dataset.i));
  });
}

// ---------- home ----------
function wireHome(): void {
  $<HTMLButtonElement>("btn-home-apk").addEventListener("click", () => {
    void (async () => {
      await pickFile();
      if (state.file) switchView("wizard");
    })();
  });
  $<HTMLButtonElement>("btn-home-dir").addEventListener("click", () => {
    void (async () => {
      await pickAndLoad();
      if (hasActiveSession()) {
        switchView("browser");
        notify(t("home.dirOpened"), "ok");
      }
    })();
  });
  $<HTMLButtonElement>("btn-home-eval").addEventListener("click", () => {
    if (!hasActiveSession()) {
      switchView("browser");
      return;
    }
    document.dispatchEvent(new CustomEvent("dexrs-gui:open-eval"));
  });
  $<HTMLButtonElement>("btn-home-recent").addEventListener("click", () => {
    show($<HTMLElement>("recent-modal"), true);
  });
  $<HTMLInputElement>("home-filter").addEventListener("input", () => renderHomeRecent());
  $<HTMLButtonElement>("btn-home-dl").addEventListener("click", () => void doDownload());
  $<HTMLButtonElement>("btn-home-useexisting").addEventListener("click", () => {
    void openSettings();
  });
  wirePalette();
  document.addEventListener("dexrs-gui:session-changed", () => {
    const has = hasActiveSession();
    $<HTMLElement>("rail-overview").hidden = !has;
    if ($<HTMLElement>("overview-view").classList.contains("hidden") === false) void renderOverview();
    $<HTMLElement>("btn-ov-code").addEventListener("click", () => switchView("browser"));
    $<HTMLElement>("btn-ov-eval").addEventListener("click", () => {
      switchView("browser");
      document.dispatchEvent(new CustomEvent("dexrs-gui:open-eval"));
    });
    $<HTMLElement>("btn-ov-agent").addEventListener("click", () => switchView("agent"));
  });
  renderOverviewHook = renderOverview;
  // init 时默认首页；后台预载上次浏览目录
  switchView("home");
}

// ---------- file picking ----------
async function pickFile(): Promise<void> {
  const sel = await open({
    multiple: false,
    directory: false,
    filters: [
      { name: "Android APK / DEX", extensions: ["apk", "dex"] },
      { name: "*", extensions: ["*"] },
    ],
  });
  if (typeof sel === "string") {
    state.file = sel;
    renderFile();
  }
}

// ---------- i18n ----------
function renderLangSelect(): void {
  const sel = $<HTMLSelectElement>("lang-select");
  sel.innerHTML = "";
  for (const l of LANGUAGES) {
    const opt = document.createElement("option");
    opt.value = l.id;
    opt.textContent = l.label;
    sel.appendChild(opt);
  }
  sel.value = getLang();
}

function onLanguageChange(): void {
  applyI18n();
  document.documentElement.lang = getLang();
  renderThemeSelect();
  renderCommands();
  renderRecent();
  if (!isTauri()) {
    const el = $<HTMLElement>("bin-status");
    el.className = "bin-status error";
    el.textContent = t("bin.preview");
  } else {
    renderBinStatus();
  }
  renderParamForm();
  renderCmdline();
}

// ---------- wiring ----------
function wire(): void {
  // view tabs & browser
  for (const id of ["rail-home", "rail-overview", "rail-wizard", "rail-browser", "rail-agent"]) {
    el(id).addEventListener("click", () => {
      switchView((el(id).dataset.view ?? "home") as ViewId);
    });
  }
  wireBrowser();
  document.addEventListener("dexrs-gui:switch-view", (e) => {
    switchView((e as CustomEvent<string>).detail as ViewId);
  });
  // language & theme
  renderLangSelect();
  renderThemeSelect();
  darkQuery.addEventListener("change", () => {
    if (themePref === "auto") applyTheme();
  });
  $<HTMLSelectElement>("theme-select").addEventListener("change", (e) => {
    setThemePref((e.target as HTMLSelectElement).value as ThemePref);
  });
  $<HTMLSelectElement>("lang-select").addEventListener("change", (e) => {
    setLang((e.target as HTMLSelectElement).value as Lang);
    onLanguageChange();
  });

  // 输入与两条路径
  const dz = $<HTMLElement>("dropzone");
  dz.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).id === "btn-clear-file") return;
    void pickFile();
  });
  $<HTMLButtonElement>("btn-clear-file").addEventListener("click", (e) => {
    e.stopPropagation();
    state.file = "";
    state.cmdId = "";
    renderFile();
    renderCommands();
  });
  $<HTMLButtonElement>("btn-analyze-session").addEventListener("click", () => {
    if (!state.file) return;
    switchView("browser");
    void openSessionInput(state.file);
  });
  $<HTMLButtonElement>("btn-toggle-batch").addEventListener("click", () => {
    const batch = $<HTMLElement>("analysis-batch");
    const on = batch.classList.contains("hidden");
    show(batch, on);
    $<HTMLButtonElement>("btn-toggle-batch").textContent = t(on ? "path.batch.hide" : "path.batch.show");
    if (on) {
      renderParamForm();
      renderCmdline();
    }
  });
  $<HTMLButtonElement>("btn-restart").addEventListener("click", () => {
    state.file = "";
    state.cmdId = "";
    state.values = {};
    state.outputDir = "";
    $<HTMLTextAreaElement>("extra-args").value = "";
    $<HTMLButtonElement>("btn-toggle-batch").textContent = t("path.batch.show");
    show($<HTMLElement>("analysis-batch"), false);
    renderFile();
    renderCommands();
  });
  $<HTMLTextAreaElement>("extra-args").addEventListener("input", () => renderCmdline());
  $<HTMLButtonElement>("btn-run").addEventListener("click", () => void startRun());
  $<HTMLButtonElement>("btn-cancel").addEventListener("click", () => {
    if (state.currentTaskId) void cancelDexrs(state.currentTaskId);
  });
  $<HTMLButtonElement>("btn-copy-cmd").addEventListener("click", () => {
    void navigator.clipboard.writeText($<HTMLElement>("cmdline").textContent ?? "");
  });

  // settings
  $<HTMLButtonElement>("btn-settings").addEventListener("click", () => void openSettings());
  // 顶栏 dexrs 状态徽标：点击直接打开设置（未安装时快速进入下载流程）
  $<HTMLElement>("bin-status").addEventListener("click", () => void openSettings());
  $<HTMLButtonElement>("btn-close-settings").addEventListener("click", () =>
    show($<HTMLElement>("settings-modal"), false),
  );
  $<HTMLButtonElement>("btn-save-settings").addEventListener("click", () => void saveSettings());
  $<HTMLButtonElement>("btn-detect-bin").addEventListener("click", () => void doDetect());
  $<HTMLButtonElement>("btn-download-bin").addEventListener("click", () => void doDownload());
  $<HTMLButtonElement>("btn-test-proxy").addEventListener("click", () => void doTestProxy());
  $<HTMLButtonElement>("btn-cancel-download").addEventListener("click", () => {
    $<HTMLButtonElement>("btn-cancel-download").disabled = true;
    $<HTMLElement>("dl-phase").textContent = t("dl.cancelling");
    void cancelDownload();
  });
  $<HTMLButtonElement>("btn-browse-bin").addEventListener("click", async () => {
    const sel = await open({
      multiple: false,
      directory: false,
      filters: [
        { name: "dexrs", extensions: ["exe", ""] },
        { name: "*", extensions: ["*"] },
      ],
    });
    if (typeof sel === "string") $<HTMLInputElement>("input-dexrs-path").value = sel;
  });

  // recent（弹窗内）
  $<HTMLButtonElement>("btn-clear-recent").addEventListener("click", () => {
    localStorage.removeItem(RECENT_KEY);
    renderRecent();
  });
  $<HTMLButtonElement>("btn-close-recent").addEventListener("click", () =>
    show($<HTMLElement>("recent-modal"), false),
  );

  // 菜单栏
  const closeMenus = (): void => {
    for (const d of document.querySelectorAll<HTMLElement>(".menu-drop")) d.classList.add("hidden");
  };
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".menu-btn")) {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const drop = document.querySelector<HTMLElement>(`.menu-drop[data-drop="${btn.dataset.menu}"]`)!;
      const wasHidden = drop.classList.contains("hidden");
      closeMenus();
      if (wasHidden) drop.classList.remove("hidden");
    });
  }
  document.addEventListener("click", () => closeMenus());
  for (const drop of document.querySelectorAll<HTMLElement>(".menu-drop")) {
    drop.addEventListener("click", (e) => e.stopPropagation());
  }
  $<HTMLButtonElement>("menu-open-apk").addEventListener("click", () => {
    closeMenus();
    switchView("wizard");
    void pickFile();
  });
  $<HTMLButtonElement>("menu-open-dir").addEventListener("click", () => {
    closeMenus();
    void pickAndLoad();
  });
  $<HTMLButtonElement>("menu-open-recent").addEventListener("click", () => {
    closeMenus();
    renderRecent();
    show($<HTMLElement>("recent-modal"), true);
  });
  $<HTMLButtonElement>("menu-view-analyze").addEventListener("click", () => {
    closeMenus();
    switchView("wizard");
  });
  $<HTMLButtonElement>("menu-view-browser").addEventListener("click", () => {
    closeMenus();
    switchView("browser");
  });
  $<HTMLButtonElement>("menu-settings").addEventListener("click", () => {
    closeMenus();
    void openSettings();
  });
  $<HTMLButtonElement>("menu-download").addEventListener("click", () => {
    closeMenus();
    void doDownload();
  });

  // ---------- 首页 ----------
  wireHome();
  document.addEventListener("dexrs-gui:session-changed", () => renderHomeStatus());
  void openLastIfAny();

  // 检查 dexrs 更新：有新版直接进入下载流程
  $<HTMLButtonElement>("menu-check-update").addEventListener("click", () => {
    closeMenus();
    void (async () => {
      const el = $<HTMLElement>("bin-status");
      el.className = "bin-status";
      el.textContent = t("bin.updateCheck");
      try {
        const info = await checkDexrsUpdate(settings.dexrs_path);
        if (info.update_available) {
          el.className = "bin-status warn";
          el.textContent = t("bin.updateStart", { v: info.latest_tag });
          void doDownload();
        } else {
          el.textContent = t("bin.upToDate", { v: info.current ?? "?" });
          setTimeout(() => void refreshBinStatus(), 3000);
        }
      } catch (err) {
        el.className = "bin-status error";
        el.textContent = t("bin.updateFail", { err: String(err).slice(0, 60) });
        setTimeout(() => void refreshBinStatus(), 4000);
      }
    })();
  });

  // 关闭后台 LSP 会话（守护进程回收）
  $<HTMLButtonElement>("menu-close-sessions").addEventListener("click", () => {
    closeMenus();
    void (async () => {
      const el = $<HTMLElement>("bin-status");
      let closed = 0;
      try {
        closed = await invoke<number>("session_close_all");
      } catch {
        closed = 0;
      }
      const orig = el.textContent;
      el.textContent = closed > 0 ? t("sessions.closed") : t("sessions.none");
      setTimeout(() => {
        el.textContent = orig ?? "";
        void refreshBinStatus();
      }, 2500);
    })();
  });

  // 打开应用数据目录（含 lsp 缓存与 eval 脚本）
  $<HTMLButtonElement>("menu-open-data").addEventListener("click", () => {
    closeMenus();
    void (async () => {
      try {
        const dir = await invoke<string>("app_data_dir");
        void openPath(dir);
      } catch {
        /* 打开失败静默 */
      }
    })();
  });

  // MCP 服务面板
  const mcpStatusText = (st: { running: boolean; port: number; input: string }): void => {
    const el2 = $<HTMLElement>("mcp-status");
    el2.textContent = st.running
      ? t("mcp.running", { port: String(st.port), input: st.input })
      : t("mcp.stopped");
    const sb = $<HTMLElement>("sb-mcp");
    if (st.running) {
      sb.innerHTML = `<i class="sb-dot up"></i>MCP :${st.port}`;
      sb.classList.remove("hidden");
    } else {
      sb.classList.add("hidden");
    }
  };
  refreshMcpHook = async (): Promise<void> => {
    try {
      const st = await mcpStatus();
      mcpStatusText(st);
      const startBtn = $<HTMLButtonElement>("btn-mcp-start");
      const stopBtn = $<HTMLButtonElement>("btn-mcp-stop");
      startBtn.disabled = st.running;
      stopBtn.disabled = !st.running;
    } catch {
      /* ignore */
    }
  };
  $<HTMLButtonElement>("menu-mcp").addEventListener("click", () => {
    closeMenus();
    const inputSel = $<HTMLInputElement>("mcp-input");
    if (!inputSel.value && state.file) inputSel.value = state.file;
    switchView("agent");
  });
  let mcpConfig = "";
  $<HTMLButtonElement>("btn-mcp-start").addEventListener("click", () => {
    void (async () => {
      const statusEl = $<HTMLElement>("mcp-status");
      statusEl.textContent = t("run.running");
      try {
        const info = await mcpStart(
          $<HTMLInputElement>("mcp-input").value.trim(),
          Number($<HTMLInputElement>("mcp-port").value) || 8631,
          $<HTMLInputElement>("mcp-token").value.trim() || null,
        );
        mcpStatusText(info.status);
        notify(`${t("mcp.started")} :${info.port}`, "ok");
        statusEl.textContent = `${t("mcp.started")} · ${t("mcp.running", { port: String(info.port), input: info.status.input })}`;
        mcpConfig = info.config_http;
        const cfg = $<HTMLPreElement>("mcp-config");
        cfg.textContent = mcpConfig;
        show(cfg, true);
        show($<HTMLButtonElement>("btn-mcp-copy"), true);
        $<HTMLButtonElement>("btn-mcp-start").disabled = true;
        $<HTMLButtonElement>("btn-mcp-stop").disabled = false;
      } catch (err) {
        statusEl.textContent = t("mcp.startFail", { err: String(err).slice(0, 80) });
      }
    })();
  });
  $<HTMLButtonElement>("btn-mcp-stop").addEventListener("click", () => {
    void (async () => {
      try {
        await mcpStop();
      } catch {
        /* ignore */
      }
      void refreshMcpHook();
      show($<HTMLPreElement>("mcp-config"), false);
      show($<HTMLButtonElement>("btn-mcp-copy"), false);
    })();
  });
  $<HTMLButtonElement>("btn-mcp-copy").addEventListener("click", () => {
    void navigator.clipboard
      .writeText(mcpConfig)
      .then(() => {
        const btn = $<HTMLButtonElement>("btn-mcp-copy");
        btn.textContent = t("mcp.copied");
        setTimeout(() => {
          btn.textContent = t("mcp.copy");
        }, 1500);
      })
      .catch(() => undefined);
  });

  // drag & drop（仅在 Tauri 环境可用）
  if (isTauri()) {
    void getCurrentWebview()
      .onDragDropEvent((ev) => {
        const p = ev.payload;
        if (p.type === "enter" || p.type === "over") {
          dz.classList.add("drag");
        } else if (p.type === "drop") {
          dz.classList.remove("drag");
          const first = p.paths[0];
          if (first && /\.(apk|dex)$/i.test(first)) {
            state.file = first;
            renderFile();
          }
        } else {
          dz.classList.remove("drag");
        }
      })
      .catch(() => undefined);
  }
}

// ---------- init ----------
function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function init(): Promise<void> {
  themePref = loadThemePref();
  applyTheme();
  wire();
  // 统一初始化入口：applyI18n + renderCommands（第二步命令卡片）+ renderRecent + 状态徽标
  onLanguageChange();

  if (!isTauri()) {
    return;
  }

  try {
    settings = await getSettings();
  } catch {
    settings = {};
  }
  await refreshBinStatus().catch(() => {
    const el = $<HTMLElement>("bin-status");
    el.className = "bin-status error";
    el.textContent = t("bin.checkfail");
  });

  unlistenOutput = await onDexrsOutput((e) => {
    if (e.task_id !== state.currentTaskId) return;
    appendLog(e.stream, e.line);
  });
  if (unlistenOutput) {
    window.addEventListener("unload", () => unlistenOutput?.());
  }

  // 下载进度事件（对话框可见时更新 UI）
  await onDexrsDownload((e) => {
    if ($<HTMLElement>("download-modal").classList.contains("hidden")) return;
    updateDownloadProgress(e);
  });
}

void init();
