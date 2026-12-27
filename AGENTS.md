# AGENTS.md — AI 协作指南

面向 AI 编码代理（Claude Code / Codex / 清言 等）在本仓库工作的约定。人类贡献者同样适用。

## 项目速览

- **Dexrs GUI**：dexrs（Android DEX/APK 反汇编与反编译 CLI）的图形前端
- 技术栈：**Tauri 2**（Rust 后端）+ **Vite/TypeScript**（前端，无框架）
- 平台目标：Windows x64、macOS（arm64/x64）、Linux（x64/arm64）

## 常用命令

```bash
npm install            # 安装前端依赖
npm run build          # tsc 严格检查 + vite 构建（改前端后必跑）
npm run tauri dev      # 本地开发（需要 Rust 1.85+ 与 Linux webkit 依赖）
npm run tauri build    # 打安装包
cargo clippy           # Rust 静态检查（在 src-tauri 下执行，警告须清零）
```

## 修改约定

1. **前端零依赖原则**：不引入 UI 框架/组件库；样式集中在 `src/style.css`，交互在 `src/main.ts`
2. **文案必须走 i18n**：
   - 静态 DOM 用 `data-i18n` / `data-i18n-html` / `data-i18n-placeholder`
   - 动态字符串用 `t("key")`；中英词条必须同时出现在 `src/i18n.ts` 的两个词典中，缺键会回退英文
   - 新增界面元素后用 `npm run build` 确认无 TS6133 之类的严格模式报错
3. **后端命令**：新增 tauri 命令后同步补 `src/api.ts` 封装；长耗时任务必须是 `async fn` + `spawn_blocking`，并提供取消命令（参考 `download_dexrs` / `cancel_download`）
4. **取消标记模式**：共享 `Arc<AtomicBool>` 挂在 `lib.rs` 的 managed state 上，阻塞循环里轮询
5. **错误约定**：前端可识别的后端错误用大写前缀（如 `DEXRS_BIN_NOT_FOUND`、`DOWNLOAD_CANCELLED`），前端据此映射 i18n 文案
6. **不要改动**：`src-tauri/tauri.conf.json` 的 identifier、图标文件（由 `scripts/gen_icons.py` 生成）

## 提交规范

- Conventional Commits：`feat:` / `fix:` / `docs:` / `ci:` / `refactor:` / `chore:`
- 本仓库当前策略：**主干保持单条规范化提交**（squash history），force push 到 `main` 会触发全平台 CI

## CI（.github/workflows/build.yml）

- 矩阵：由仓库变量 `BUILD_MATRIX`（matrix JSON）驱动，未设置时默认仅 windows-latest；全平台 JSON 见 docs/RELEASE.md
- Actions 版本注意：checkout@v7、setup-node@v7、upload-artifact@v7、download-artifact@v8（均为 Node 24，勿降回 Node 20 版本，会有 deprecation 告警）
- Windows 产物：MSI、NSIS 安装器、便携版 zip（`portable/`）
- macos runner 若报 "configuration not supported"，改用 `macos-latest` 标签
