# 架构

## 总览

```
┌────────────────────────── Tauri 2 ──────────────────────────┐
│  前端 (Vite + TypeScript, src/)                              │
│    任务向导 / 参数 schema (commands.ts) / i18n (i18n.ts)      │
│    主题系统 (auto/light/dark) / 日志面板 / 设置 / 下载对话框   │
│        │ invoke()                    ▲ event                │
│        ▼                             │ (流式输出/下载进度)    │
│  Rust 后端 (src-tauri/src/)                                  │
│    binary.rs   检测 / 异步下载 / SHA256 校验 / 解压安装 / 取消 │
│    tasks.rs    子进程 spawn / 流转发 / 取消                   │
│    settings.rs settings.json 持久化                          │
└──────────────────────────────┬──────────────────────────────┘
                               ▼
                      dexrs 二进制（CLI 子进程）
```

## 关键设计

### 进程模型

- GUI 与 dexrs 是**父子进程**关系，不依赖守护进程；`run_dexrs` 用 `Command::spawn` 启动，
  stdout/stderr 各起一个 reader 线程逐行 `emit("dexrs-output")` 转发到前端
- 取消：`cancel_dexrs` 置位 `AtomicBool` 并 kill；run 循环以 150ms 轮询 `try_wait` 回收

### 下载安装（binary.rs）

- `download_dexrs` 是 **async 命令**，实际工作在 `spawn_blocking` 中执行，不阻塞主线程
- 流程：查 Release → 按平台匹配资产（`{arch}-{os}`）→ 流式下载（512KB 粒度 emit 进度）→
  SHA256SUMS 校验（不匹配即删除报错）→ `tar -xf` 解压 → 提取二进制到 `app_data_dir/bin/`
- 取消：`DownloadCancel(Arc<AtomicBool>)`，读循环与阶段间隙轮询；取消时删除半成品文件，
  返回 `DOWNLOAD_CANCELLED` 前缀错误，前端映射为本地化文案
- GitHub 代理：设置 `gh_proxy` 为加速前缀（如 `https://ghfast.top`）时，api.github.com 与
  github.com 下载链接统一改写为 `{proxy}/{原始 URL}`；`test_gh_proxy` 命令验证连通性
  （返回最新版本号）。代理留空则直连

### 命令 schema 化

`src/commands.ts` 声明每个 dexrs 子命令的参数表单（字段类型 / CLI flag / i18n 键），
前端据此渲染，`buildArgs()` 拼装最终参数；新增 CLI 参数只需加字段。

### i18n

- 词典在 `src/i18n.ts`（zh-CN / en-US），`t()` 支持变量插值
- 静态 DOM：`data-i18n` 系列 attribute；动态字符串：`t()`；语言偏好存 localStorage，
  默认跟随 `navigator.language`

### 主题

- 全部颜色走 CSS 变量；`:root` 与 `:root[data-theme="dark"]` 为深色，
  `:root[data-theme="light"]` 为浅色
- 偏好（auto/light/dark）存 localStorage；auto 通过 `matchMedia("prefers-color-scheme")`
  解析并监听系统变化实时切换

## 目录索引

| 路径 | 内容 |
| --- | --- |
| `src/main.ts` | UI 逻辑（向导 / 设置 / 主题 / 下载对话框） |
| `src/commands.ts` | dexrs 命令 schema 与参数拼装 |
| `src/i18n.ts` | 词典与 t() |
| `src/api.ts` | invoke/事件封装 |
| `src-tauri/src/binary.rs` | 二进制检测、下载、安装 |
| `src-tauri/src/tasks.rs` | 子进程执行与取消 |
| `src-tauri/src/settings.rs` | 设置持久化 |
| `.github/workflows/build.yml` | 五平台构建矩阵 |
| `scripts/gen_icons.py` | 图标生成（PNG/ICO/ICNS，纯 stdlib） |
