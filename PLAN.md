# 路线图（Plan）

> 当前版本 v0.1.0。阶段划分延续最初选型（原型 C：先向导后浏览器）。
> ⚠️ 服务端接口形状（outline/manifest/findCallPath/eval 高级参数）为按 dexrs 源码推断实现，均带兜底逻辑；待真实 APK 验证反馈修正。

## ✅ 阶段一 · 任务向导（已完成）

- [x] 四步向导：选文件（拖拽）→ 命令卡片 → 参数表单 → 执行
- [x] 全命令覆盖：info / disasm / decompile / unpack / export / plugins / eval
- [x] decompile 插件链可视化（string-decrypt / cfg-deobf / smart-naming）
- [x] 实时流式日志、任务取消、最近任务还原
- [x] dexrs 二进制管理：手动路径 / PATH 检测 / 应用内下载（SHA256 校验）
- [x] 下载异步化 + 独立进度对话框（支持取消，不阻塞 UI）
- [x] 多语言（zh-CN / en-US）、主题（auto / light / dark）
- [x] 五平台 CI（Windows MSI+NSIS+便携版、macOS dmg×2、Linux deb/rpm/AppImage）

## ✅ 阶段二 · 三栏代码浏览器 + serve 会话（已完成，89a2671）

## ✅ 阶段三 · 逆向工作流深化（已完成，f4a9313）
- [x] 调用面板（findCalls/findCallPath）、Kotlin 目标、组合搜索、xref 分页、字符串区块化
- [x] UI 重构：菜单栏、单面板布局、最近任务弹窗
- [x] 虚拟滚动、搜索分页、三态代码视图（smali/IR/Java）、右栏（概要/大纲/xref/调用/字符串引用）
- [x] 大类性能：窗口化 chunk（DOM 有界，几何纯函数 Node 回归 11/11）
- [x] eval 沙箱基础（evalSession Open/Call/Close，方法自动预填，JSON 数组参数）
- [x] eval 高级参数：预设 chips（clean-device/root-clean/telemetry-noop/net-offline/all-permissions/dexguard，可多选）+ 通配打桩（逗号分隔 io.sentry.**）+ 方法打桩 JSON 编辑器

## 🚧 阶段四 · 评估深化与工程化（进行中）
- [x] 调用面板：dexrs/findCalls 调用点（类/方法模式）+ dexrs/findCallPath 调用链（from 当前类/方法 → 目标，depth 4 / 8 条路径，步骤可点击跳类）
- [x] Kotlin 反编译目标：分析页选择 Java/Kotlin，session_open 透传 dexrs/openProject target；Java 视图按目标取 .kt/.java
- [x] 组合搜索汇总：搜索类型新增「全部」，字符串+符号+资源并行汇总（数字/长十六进制输入追加常量），Promise.allSettled 容错，带类型徽标与总数
- [x] 交叉引用分页：dexrs/references nextCursor + 加载更多
- [x] 字符串引用展示区块化（不再覆盖右栏概要/大纲）
- [x] UI 重构：菜单栏（文件/视图/工具），常驻右侧栏移除，最近任务收进弹窗（菜单「文件 → 最近任务…」）
## 🚧 阶段四 · 沙箱求值深化

- [ ] 基于 `dexrs serve` 守护模式的会话管理（大 APK 开会话提速；Rust 端工作量较大，后置）
- [x] 左栏：类树（目录折叠、增量搜索过滤）
- [x] 中栏：代码视图（smali / Java / Kotlin / XML / JSON 轻量语法高亮，大文件截断保护）
- [x] 右栏：文件信息 + 静态概要（smali：类名/父类/方法数/字段数；java：包名/类名）
- [x] 中栏：行号、文件内查找（计数 + Enter/↑↓ 跳转）、大文件分块渲染（1500 行/块）
- [x] 入口：任务完成后一键「在浏览器中打开」输出目录，或手动选择目录（记住上次路径）

（以下为本阶段后续项）
- [x] serve 会话管理：Rust 端 LSP 客户端（`dexrs lsp` stdio、Content-Length 帧、JSON-RPC id 关联、服务端请求回 null、shutdown/exit 生命周期），全部移入 spawn_blocking；命令 `session_open` / `session_request` / `session_close`；离线集成测试（UnixStream mock 服务端）覆盖帧协议、生命周期与并发关联
- [x] 会话模式浏览：`dexrs/listPackages` 钻取包树 + `workspace/symbol` 类列表 + `dexrs/smali` 类反汇编 + `dexrs/references` 交叉引用（to/from 切换、点击跳转类）
- [x] 会话搜索面板：字符串（含解密串、点击查看引用位置并跳类）/ 符号 / 常量（整数与 hex 字节）/ 资源
- [x] 虚拟滚动：窗口化 chunk + 等高占位，10 万行类 DOM 有界；几何逻辑纯函数化并经 Node 回归（11/11）
- [x] 会话搜索分页（nextCursor + 加载更多；symbols 服务端上限 200）
- [ ] 左栏：按类/资源/字符串分组
- [ ] 中栏：代码视图（smali / Java / Kotlin 三态切换、语法高亮、行内 R.* 注释）
- [ ] 右栏：方法信息 / 交叉引用（xref）/ 字符串表
- [ ] 大 APK 性能：虚拟滚动 + 服务端分页（参考 dexrs LSP 的符号索引与惰性反编译缓存）
- [ ] 入口：向导执行 decompile/export 后一键「在浏览器中查看」

## 🚧 阶段四 · 沙箱求值深化（进行中，edbff72）
- [x] eval 产物/事件浏览：captured_artifacts（kind/path/size，base64 内联可保存至本地）+ captured_events 摘要；missing_env 建议打桩一键填入编辑器
- [x] 修复：Windows 下 dexrs 版本检测与 tar 解压闪烁命令行窗口（CREATE_NO_WINDOW）
- [x] eval 全参数补齐：minSdk / maxFuel / maxDepth / caller / captureCalls / setupCalls / httpMocks / vfsSeeds（前端校验 JSON，非空才发送）
- [x] JS 脚本 CLI 桥接（方案 A，仅 macOS/Linux）：脚本编辑器 → save_eval_script 落盘 → `dexrs eval --input --script --json --dump-artifacts` 任务流式日志 → 打开产物目录；Windows 检测 script_supported=false 显示说明（dexrs --script 结构性不支持 Windows：tmpfs/QuickJS 子进程）
- [x] `unpack` 报告结构化展示：文件浏览打开 unpack-report.json 渲染结构化面板（摘要/状态徽标/入口方法/前置调用/恢复 DEX 表/产物保存/事件/缺失环境，可切换原始 JSON）

## 🎨 技术栈
- [x] CSS 迁移 Tailwind v4（@tailwindcss/vite 插件 + `@import "tailwindcss"`；preflight 经截图冒烟确认未破坏既有手写组件层；新代码逐步采用 utilities）

## 🧰 工程化
- [ ] 应用内检查并更新 dexrs 版本（比对本地与 GitHub latest release，一键升级）— 建议下一个实现
- [ ] 更新器（Tauri updater + Release 元数据）
- [ ] Windows 代码签名 / macOS notarization（依赖证书）
- [ ] 更多语言包（i18n 架构就绪，填词条即可）
- [ ] 会话多项目 / dexrs/listProjects 支持（依 dexrs 能力评估，后置）
