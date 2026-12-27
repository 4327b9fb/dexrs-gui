# Dexrs GUI

[dexrs](https://github.com/Arsylk/dexrs)（Rust 编写的 Android DEX/APK 反汇编器、静态分析引擎与 Java/Kotlin 反编译器）的跨平台图形前端，基于 **Tauri 2** 构建。

> dexrs 官方仅提供 CLI / LSP / MCP 接口，本项目为其补位 GUI。

## 当前功能（阶段一 · 任务向导）

- **四步向导**：选择 APK/DEX 文件 → 选择命令 → 配置参数 → 执行
- **多语言**：简体中文 / English，顶栏切换，默认跟随系统语言
- **主题**：自动（跟随系统）/ 浅色 / 深色，设置中切换
- **下载体验**：独立进度对话框（百分比 + 字节数 + 阶段提示），支持中途取消，不阻塞界面
- **GitHub 代理**：设置加速前缀（如 ghfast.top），下载 Release 与 API 走代理，可一键测试连通性
- 支持全部核心命令：`info` / `disasm` / `decompile` / `unpack` / `export` / `plugins` / `eval`
- `decompile` 插件链可视化勾选（string-decrypt、cfg-deobf、smart-naming、--resolve-resources）
- 高级参数自由填写（支持引号包裹含空格的值）
- 实时流式日志输出、一键终止任务
- `dexrs` 二进制管理：手动指定路径 / 系统 PATH 自动检测 / 应用内一键下载最新 Release 并 **SHA256 校验**
- 最近任务记录（localStorage），点击可还原配置
- 拖拽或选择 `.apk` / `.dex` 文件

## 多语言

界面支持 **简体中文 / English**：顶栏下拉切换，默认跟随浏览器语言，偏好保存在 localStorage。

新增语言：在 `src/i18n.ts` 中复制一份 `Record<string, string>` 词典、补齐键值，并注册进 `LANGUAGES` 与 `DICTS`；界面文案通过 `data-i18n` / `data-i18n-html` / `data-i18n-placeholder` 属性或 `t()` 函数引用，新增文案只需加键。

## 平台支持

| 平台 | 架构 | 打包产物 |
| --- | --- | --- |
| Windows | x86_64 | `.msi` / `.exe` |
| macOS | aarch64（Apple Silicon）/ x86_64 | `.dmg` |
| Linux | x86_64 / aarch64 | `.deb` / `.rpm` / `.AppImage` |

## 开发

### 环境要求

- Node.js ≥ 18、npm ≥ 9
- Rust ≥ 1.85（dexrs 同款要求；国内可用镜像安装：`RUSTUP_DIST_SERVER=https://rsproxy.cn RUSTUP_UPDATE_ROOT=https://rsproxy.cn/rustup`）
- Linux 额外依赖：

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  librsvg2-dev libxdo-dev libssl-dev patchelf
```

### 本地运行

```bash
npm install
npm run tauri dev     # 开发模式（热重载）
npm run tauri build   # 产物在 src-tauri/target/release/bundle/
```

### 图标再生成（可选）

```bash
python3 scripts/gen_icons.py
```

## dexrs 二进制获取方式

GUI 启动时按以下优先级自动检测 dexrs：

1. **设置中手动指定的路径**
2. **应用数据目录**（通过设置面板「自动下载最新 Release」安装，自动从 GitHub Releases 下载对应平台二进制并校验 SHA256）
3. **系统 PATH**

下载的 SHA256 校验依据 Release 官方 `SHA256SUMS.txt`，不匹配会直接报错并删除文件。

## 架构

```
┌────────────────────────── Tauri 2 ──────────────────────────┐
│  前端 (Vite + TypeScript, src/)                              │
│    任务向导 / 参数 schema (commands.ts) / 日志面板 / 设置     │
│        │ invoke()                    ▲ event                │
│        ▼                             │ (流式输出/下载进度)   │
│  Rust 后端 (src-tauri/src/)                                  │
│    binary.rs   检测 / 下载 / SHA256 校验 / 解压安装           │
│    tasks.rs    子进程 spawn / stdout·stderr 流转发 / 取消     │
│    settings.rs settings.json 持久化                          │
└──────────────────────────────┬──────────────────────────────┘
                               ▼
                      dexrs 二进制（CLI 子进程）
```

关键设计：

- **纯子进程模型**：不依赖 dexrs 守护进程；stdout/stderr 逐行通过 Tauri 事件流转发到前端。
- **命令 schema 化**：`src/commands.ts` 声明每个命令的参数表单，新增 CLI 参数只需加字段。
- **取消安全**：`cancel_dexrs` 直接 kill 子进程，Rust 侧轮询 `try_wait` 回收。

## 路线图

见 [PLAN.md](PLAN.md)。架构细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，构建与发布见 [docs/RELEASE.md](docs/RELEASE.md)。AI 协作约定见 [AGENTS.md](AGENTS.md)。

## License