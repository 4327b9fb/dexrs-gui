# 路线图（Plan）

> 版本 v0.1.0（功能累计远超首版，待发布时统一提版）。选型：原型 C——先任务向导，后代码浏览器。
> ⚠️ LSP 接口形状（outline / manifest / findCallPath / eval 高级参数 / listProjects）按 dexrs 源码推断实现，均带兜底；**待真实 APK 验证反馈修正**。
> 仓库：<https://github.com/4327b9fb/dexrs-gui>（CI 五平台产物见 Actions）。

## ✅ 任务向导

- 四步流程：选文件（拖拽/对话框）→ 命令卡片 → 参数表单 → 执行；全命令覆盖 info / disasm / decompile / unpack / export / plugins / eval
- decompile 插件链可视化（string-decrypt / cfg-deobf / smart-naming）
- 实时流式日志、任务取消、最近任务（菜单「文件 → 最近任务…」还原）
- dexrs 二进制管理：手动路径 / PATH 检测 / 应用内下载（SHA256 校验、代理加速、异步进度对话框）；**更新检查**（工具菜单，比对其 GitHub latest，有新版直接进下载流）
- 多语言 zh-CN / en-US、主题 auto / light / dark、菜单栏（文件 / 视图 / 工具）
- 工具菜单：设置 / 检查更新 / 下载 dexrs / 关闭后台会话 / 打开数据目录
- **MCP 服务面板**：工具菜单一键把当前 APK 以 `dexrs mcp --http 127.0.0.1:<port>` 暴露给外部 AI Agent（可选 Bearer 令牌），生成/复制客户端配置片段，启动失败透传 stderr；工具面覆盖 decompile_class / eval_session_* / find_calls 等全逆向能力

## ✅ 代码浏览器（三栏 + 会话）

- 左栏：包树钻取（listPackages + workspace/symbol）、增量过滤；右栏：概要 / 大纲 / xref（to/from、分页）/ 调用面板（findCalls + findCallPath 步骤可跳转）/ 字符串引用区块化
- 中栏：smali / IR / Java 三态、语法高亮、行号、文件内查找、虚拟滚动（10 万行 DOM 有界，chunk 几何纯函数 + Node 回归）
- 入口：任务完成一键打开输出目录；目录浏览模式记住上次路径
- 搜索：字符串（含解密串）/ 符号 / 常量 / 资源 / 全部（并行汇总带类型徽标）、分页
- Kotlin 目标：会话 target 透传，Java 视图按目标取 .kt/.java
- **项目切换器**：listProjects 探测，多项目时下拉经 openProject 同进程切换（单项目/不支持时隐藏）
- unpack-report.json 结构化面板（摘要/状态徽标/入口/前置调用/恢复 DEX 表/产物保存/事件/缺失环境，可切原始 JSON）

## ✅ 会话与守护模式

- Rust LSP 客户端：`dexrs lsp` stdio、Content-Length 帧、JSON-RPC id 关联、服务端请求回 null、shutdown/exit 生命周期；UnixStream mock 集成测试
- **守护池**：session_close 转空闲池（key=input|target），同输入重开秒开；懒回收 5 分钟超时、上限 2 个、死亡检测；锁纪律（reap 在锁外，无重入）
- eval 沙箱：Open/Call/Close + 预设 chips（clean-device / root-clean / telemetry-noop / net-offline / dexguard）+ 通配打桩 + 方法打桩 + 全参数（minSdk / maxFuel / maxDepth / caller / captureCalls / setupCalls / httpMocks / vfsSeeds）
- 产物/事件浏览（base64 可保存）、missing_env 一键填入打桩
- JS 脚本 CLI 桥接（仅 macOS/Linux，`--script` + 流式日志 + 产物目录；Windows 静默说明）
- Windows：CREATE_NO_WINDOW 消除命令行闪烁

## ✅ 工程与样式

- 五平台 CI：Windows MSI+NSIS+便携版、macOS dmg×2、Linux deb/rpm/AppImage
- Tailwind v4（@tailwindcss/vite）+ 手写组件层渐进迁移 utilities；响应式断点 720px / 480px（420×800 无头验证：无横向滚动、弹窗单列、顶栏折行）
- 交互原型：单文件 dist + mock 桥（全流程可点，演练发现并修复 evalSessionClose 字段名 bug）

## ⏳ 待办

- [ ] **真实 APK 验证**：LSP 形状推断的兜底需要真数据修正（唯一方向性未知）
- [ ] 版本提升 + GitHub Release（tag 触发产物挂载）
- [ ] Tauri updater（GUI 自更新，依赖 Release 元数据与签名）
- [ ] Windows 代码签名 / macOS notarization（需证书）
- [ ] 更多语言包（填词条即可）
- [ ] `serve` 守护常驻（跨 GUI 重启保活进程）与 listProjects 之外的会话能力（依上游）
