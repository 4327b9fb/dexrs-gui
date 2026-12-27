/**
 * 轻量 i18n：内置词典 + t() 取词 + DOM 应用（data-i18n / data-i18n-placeholder）。
 * 语言偏好保存在 localStorage，默认跟随浏览器语言。
 */

export type Lang = "zh-CN" | "en-US";

export const LANGUAGES: { id: Lang; label: string }[] = [
  { id: "zh-CN", label: "简体中文" },
  { id: "en-US", label: "English" },
];

const ZH: Record<string, string> = {
  // topbar
  "settings": "设置",
  "bin.detecting": "dexrs 检测中…",
  "bin.ok": "dexrs {v} · {src}",
  "bin.notfound": "dexrs 未找到 · 点击设置配置",
  "bin.checkfail": "dexrs 检测失败 · 请打开设置检查",
  "bin.preview": "浏览器预览模式 · 未连接 Tauri 后端（请用 npm run tauri dev 运行）",
  "src.custom": "自定义路径",
  "src.app": "应用数据目录",
  "src.path": "系统 PATH",
  // steps
  "step.file": "选择文件",
  "step.cmd": "选择命令",
  "step.params": "配置参数",
  "step.run": "执行",
  "step1.title": "选择 APK / DEX 文件",
  "step1.drop": "点击选择文件，或将 <b>.apk</b> / <b>.dex</b> 拖到此处",
  "step1.change": "更换",
  "step1.next": "下一步：选择命令",
  "step2.title": "选择 dexrs 命令",
  "step3.title": "配置参数",
  "step3.advanced": "高级参数（附加 CLI 参数）",
  "step3.advanced.ph": "例如：--verify enforce --no-defaults",
  "step3.advanced.hint": "支持引号包裹含空格的参数；命令名与输入文件路径会自动添加，无需重复填写。",
  "step.next.params": "下一步：配置参数",
  "step.next.run": "下一步：执行",
  "step.prev": "上一步",
  // step 4
  "step4.title": "执行",
  "run.copy": "复制",
  "run.start": "开始执行",
  "run.cancel": "终止",
  "run.running": "运行中…",
  "run.done": "任务已终止",
  "run.success": "执行成功 · 耗时 {s}s",
  "run.fail": "执行失败 · 退出码 {code} · 耗时 {s}s",
  "run.openOut": "打开输出目录",
  "run.copyLog": "复制日志",
  "run.nobin": "无法执行：未找到 dexrs 二进制。请在「设置」中指定路径或下载最新 Release。",
  "run.failRaw": "无法执行：",
  "step4.backParams": "返回参数",
  "step4.newTask": "新任务",
  // sidebar
  "recent.title": "最近任务",
  "recent.clear": "清空",
  "recent.empty": "暂无任务。执行过的任务会记录在这里，点击可快速还原配置。",
  "recent.success": "✓ 成功",
  "recent.cancelled": "⊘ 已终止",
  "recent.fail": "✕ 失败",
  // settings modal
  "settings.title": "设置 · dexrs 二进制",
  "settings.pathLabel": "dexrs 可执行文件路径（留空则自动检测）",
  "settings.pathPlaceholder": "例如：/usr/local/bin/dexrs",
  "settings.proxyLabel": "GitHub 代理（可选，加速下载）",
  "settings.proxyPh": "https://ghfast.top",
  "settings.proxyHint": "留空直连。填写加速前缀后将代理 api.github.com 与 github.com 下载链接（常见：ghfast.top、ghproxy.net 等）；点击「测试」验证连通性，代理设置保存后生效。",
  "settings.proxyTest": "测试",
  "settings.proxyOk": "连接成功 · 最新版本 {tag}",
  "settings.proxyFail": "连接失败：{err}",
  "settings.browse": "浏览",
  "settings.detect": "检测",
  "settings.download": "自动下载最新 Release",
  "settings.save": "保存",
  "settings.detecting": "检测中…",
  "settings.found": "找到 dexrs\n路径：{path}\n版本：{ver}\n来源：{src}",
  "settings.notfound": "未找到 dexrs。可手动填写路径，或点击「自动下载最新 Release」。",
  "settings.dlfail": "下载失败：{err}",
  "settings.detectfail": "检测失败：{err}",
  "settings.dlOk": "下载并安装完成\n路径：{path}\n版本：{ver}",
  "settings.dlNoBin": "下载流程结束，但未找到可用二进制，请查看日志。",
  "settings.done": "完成",
  "settings.failed": "失败",
  "settings.dlHint": "优先级：手动指定路径 → 应用数据目录（自动下载）→ 系统 PATH。也可从 <span class=\"mono\">github.com/Arsylk/dexrs/releases</span> 手动下载并校验 SHA256。",
  // param form
  "form.outputLabel": "输出目录",
  "form.outputPlaceholder": "留空则在输入文件同目录生成",
  "form.pick": "选择",
  // language & theme
  "lang.label": "语言",
  "view.wizard": "任务向导",
  "view.browser": "代码浏览器",
  "browser.openDir": "打开导出目录",
  "browser.filter": "搜索类 / 文件…",
  "browser.empty": "尚未打开目录。先用向导执行 export / decompile / disasm（带输出目录），或点击左上「打开导出目录」。",
  "browser.loadFail": "读取目录失败：{err}",
  "browser.openInBrowser": "在浏览器中打开",
  "browser.noSelection": "在左侧选择一个文件查看",
  "browser.file": "文件",
  "browser.size": "大小",
  "browser.lines": "行数",
  "browser.type": "类型",
  "browser.truncated": "文件过大，仅加载前 2 MB",
  "browser.items": "{n} 个文件",
  "browser.noMatch": "无匹配文件",
  "browser.search": "在文件中查找…",
  "analysis.title": "分析",
  "path.session.title": "交互分析",
  "path.session.desc": "直接打开会话：实时浏览 smali、交叉引用与字符串搜索，无需先导出",
  "path.session.go": "打开会话",
  "path.batch.title": "批量任务",
  "path.batch.desc": "选择 dexrs 子命令与参数，执行导出 / 反编译等批量作业",
  "path.batch.show": "配置命令",
  "path.batch.hide": "收起",
  "search.strings": "字符串",
  "search.symbols": "符号",
  "search.constants": "常量",
  "search.resources": "资源",
  "search.ph": "搜索（支持 contains / glob / regex）…",
  "search.go": "搜索",
  "search.back": "← 返回树",
  "search.noResult": "无结果",
  "search.sites": "{n} 处引用",
  "search.decrypted": "解密",
  "search.needSession": "搜索需要先打开会话",
  "kind.smali": "Smali",
  "kind.ir": "SSA IR",
  "kind.java": "Java",
  "kind.javaWaiting": "正在反编译该类（最多等 30 秒）…",
  "kind.javaTimeout": "反编译超时，请稍后重试或改用 Smali/IR 视图",
  "browser.openSession": "打开会话（APK/DEX）",
  "browser.sessionMode": "会话",
  "browser.dirMode": "目录",
  "browser.pkgBack": "← 上一级",
  "browser.pkgClassCount": "{n} 类",
  "browser.sessionLoading": "正在索引（首次打开较大 APK 需数秒）…",
  "browser.sessionOpenFail": "打开会话失败：{err}",
  "browser.xrefTitle": "交叉引用（{dir}）",
  "browser.xrefTo": "引用此",
  "browser.xrefFrom": "此引用",
  "browser.xrefNone": "无引用记录",
  "browser.sessionClose": "关闭会话",
  "browser.showMore": "加载更多（剩余 {n} 行）",
  "browser.stats.class": "类名",
  "browser.stats.super": "父类",
  "browser.stats.package": "包名",
  "browser.stats.methods": "方法数",
  "browser.stats.fields": "字段数",
  "theme.label": "主题",
  "theme.auto": "自动（跟随系统）",
  "theme.light": "浅色",
  "theme.dark": "深色",
  // download dialog
  "dl.title": "下载 dexrs 二进制",
  "dl.phase.resolve": "解析最新 Release…",
  "dl.phase.download": "下载中 {pct}（{got} / {total}）",
  "dl.phase.downloadInd": "下载中 {got}（总大小未知）",
  "dl.phase.verify": "校验 SHA256…",
  "dl.phase.extract": "解压安装…",
  "dl.phase.done": "安装完成",
  "dl.cancel": "取消下载",
  "dl.cancelling": "正在取消…",
  "dl.cancelled": "已取消下载",
  // commands
  "cmd.info.desc": "查看 APK / DEX 容器信息（manifest、多 dex、签名等）",
  "cmd.disasm.desc": "反汇编为 baksmali 兼容 smali，可带 DEX code-unit 偏移",
  "cmd.decompile.desc": "反编译为 Java / Kotlin，支持插件链（解密 / 去混淆 / 智能命名）",
  "cmd.unpack.desc": "脱壳：恢复 stage-2 DEX / JAR 产物与 unpack-report",
  "cmd.export.desc": "整包导出 Java / Kotlin 工程（多线程确定性输出）",
  "cmd.plugins.desc": "列出内置插件及其 -P 参数",
  "cmd.eval.name": "eval · 高级",
  "cmd.eval.desc": "沙箱求值：方法执行、Java 探针、JS 脚本（自由填写完整参数）",
  // fields
  "field.class.label": "类名（--class，可选，留空处理全部类）",
  "field.class.ph": "com.example.Auth",
  "field.offsets.label": "输出 DEX code-unit 偏移（--offsets）",
  "field.target.label": "目标语言（--target）",
  "field.plugins.label": "插件（--plugins）",
  "field.resolve.label": "内联 R.* 资源注释（--resolve-resources）",
  "field.preset.label": "脱壳预设（--preset）",
  "field.runidbg.label": "ARM64 联合模拟（--runidbg，需 Linux x86-64 + runidbg）",
  "field.stripped.label": "Kotlin 元数据被剥离时（--kotlin-stripped）",
  "field.evalExtra.label": "eval 参数（完整填写，不含 eval 与输入文件）",
  "field.evalExtra.ph": '--method "Lcom/example/Crypto;->dec(...)" --arg "str:aGVsbG8="',
  // options
  "opt.java": "Java",
  "opt.kotlin": "Kotlin（Java 兜底）",
  "opt.plugins.all": "全部（推荐）",
  "opt.plugins.sd": "string-decrypt · 字符串解密",
  "opt.plugins.cfg": "cfg-deobf · 控制流去混淆",
  "opt.plugins.sn": "smart-naming · 智能命名",
  "opt.plugins.none": "不启用插件",
  "opt.preset.dexguard": "dexguard",
  "opt.preset.none": "不使用预设",
};

const EN: Record<string, string> = {
  "settings": "Settings",
  "bin.detecting": "Detecting dexrs…",
  "bin.ok": "dexrs {v} · {src}",
  "bin.notfound": "dexrs not found · configure in Settings",
  "bin.checkfail": "dexrs detection failed · open Settings",
  "bin.preview": "Browser preview · no Tauri backend (run npm run tauri dev)",
  "src.custom": "custom path",
  "src.app": "app data dir",
  "src.path": "system PATH",
  "step.file": "File",
  "step.cmd": "Command",
  "step.params": "Parameters",
  "step.run": "Run",
  "step1.title": "Select an APK / DEX file",
  "step1.drop": "Click to browse, or drop an <b>.apk</b> / <b>.dex</b> file here",
  "step1.change": "Change",
  "step1.next": "Next: choose command",
  "step2.title": "Choose a dexrs command",
  "step3.title": "Configure parameters",
  "step3.advanced": "Advanced (extra CLI arguments)",
  "step3.advanced.ph": "e.g. --verify enforce --no-defaults",
  "step3.advanced.hint": "Quotes are supported for values with spaces; the command name and input path are added automatically.",
  "step.next.params": "Next: configure parameters",
  "step.next.run": "Next: run",
  "step.prev": "Back",
  "step4.title": "Run",
  "run.copy": "Copy",
  "run.start": "Start",
  "run.cancel": "Cancel",
  "run.running": "Running…",
  "run.done": "Task cancelled",
  "run.success": "Success · took {s}s",
  "run.fail": "Failed · exit code {code} · took {s}s",
  "run.openOut": "Open output folder",
  "run.copyLog": "Copy log",
  "run.nobin": "Cannot run: dexrs binary not found. Set a path or download the latest release in Settings.",
  "run.failRaw": "Cannot run: ",
  "step4.backParams": "Back to parameters",
  "step4.newTask": "New task",
  "recent.title": "Recent tasks",
  "recent.clear": "Clear",
  "recent.empty": "No tasks yet. Finished tasks are listed here; click one to restore its configuration.",
  "recent.success": "✓ Success",
  "recent.cancelled": "⊘ Cancelled",
  "recent.fail": "✕ Failed",
  "settings.title": "Settings · dexrs binary",
  "settings.pathLabel": "Path to the dexrs executable (leave empty to auto-detect)",
  "settings.pathPlaceholder": "e.g. /usr/local/bin/dexrs",
  "settings.proxyLabel": "GitHub proxy (optional, speeds up downloads)",
  "settings.proxyPh": "https://ghfast.top",
  "settings.proxyHint": "Leave empty for direct connection. When set, api.github.com and github.com download URLs are routed through the prefix (e.g. ghfast.top, ghproxy.net). Use Test to check connectivity; proxy takes effect after saving.",
  "settings.proxyTest": "Test",
  "settings.proxyOk": "Connected · latest {tag}",
  "settings.proxyFail": "Failed: {err}",
  "settings.browse": "Browse",
  "settings.detect": "Detect",
  "settings.download": "Download latest release",
  "settings.save": "Save",
  "settings.detecting": "Detecting…",
  "settings.found": "Found dexrs\nPath: {path}\nVersion: {ver}\nSource: {src}",
  "settings.notfound": "dexrs not found. Enter a path manually, or click \"Download latest release\".",
  "settings.dlfail": "Download failed: {err}",
  "settings.detectfail": "Detection failed: {err}",
  "settings.dlOk": "Downloaded and installed\nPath: {path}\nVersion: {ver}",
  "settings.dlNoBin": "Download finished but no usable binary was found. Check the log.",
  "settings.done": "Done",
  "settings.failed": "Failed",
  "settings.dlHint": "Priority: manual path → app data dir (auto download) → system PATH. You can also download manually from <span class=\"mono\">github.com/Arsylk/dexrs/releases</span> and verify SHA256.",
  "form.outputLabel": "Output directory",
  "form.outputPlaceholder": "Leave empty to generate next to the input file",
  "form.pick": "Choose",
  "lang.label": "Language",
  "view.wizard": "Task Wizard",
  "view.browser": "Code Browser",
  "browser.openDir": "Open export directory",
  "browser.filter": "Search classes / files…",
  "browser.empty": "No directory opened yet. Run export / decompile / disasm with an output directory in the wizard, or click “Open export directory” above.",
  "browser.loadFail": "Failed to read directory: {err}",
  "browser.openInBrowser": "Open in browser",
  "browser.noSelection": "Select a file on the left to view it",
  "browser.file": "File",
  "browser.size": "Size",
  "browser.lines": "Lines",
  "browser.type": "Type",
  "browser.truncated": "File is too large; only the first 2 MB is loaded",
  "browser.items": "{n} files",
  "browser.noMatch": "No matching files",
  "browser.search": "Find in file…",
  "analysis.title": "Analyze",
  "path.session.title": "Interactive analysis",
  "path.session.desc": "Open a session directly: browse smali, xrefs and string search without exporting first",
  "path.session.go": "Open session",
  "path.batch.title": "Batch task",
  "path.batch.desc": "Pick a dexrs subcommand with parameters to run exports / decompilation",
  "path.batch.show": "Configure command",
  "path.batch.hide": "Collapse",
  "search.strings": "Strings",
  "search.symbols": "Symbols",
  "search.constants": "Constants",
  "search.resources": "Resources",
  "search.ph": "Search (contains / glob / regex)…",
  "search.go": "Search",
  "search.back": "← Back to tree",
  "search.noResult": "No results",
  "search.sites": "{n} sites",
  "search.decrypted": "decrypted",
  "search.needSession": "Open a session first to search",
  "kind.smali": "Smali",
  "kind.ir": "SSA IR",
  "kind.java": "Java",
  "kind.javaWaiting": "Decompiling class (up to 30s)…",
  "kind.javaTimeout": "Decompile timed out; retry later or use Smali/IR view",
  "browser.openSession": "Open session (APK/DEX)",
  "browser.sessionMode": "Session",
  "browser.dirMode": "Directory",
  "browser.pkgBack": "← Up one level",
  "browser.pkgClassCount": "{n} classes",
  "browser.sessionLoading": "Indexing (large APKs take a few seconds)…",
  "browser.sessionOpenFail": "Failed to open session: {err}",
  "browser.xrefTitle": "Cross references ({dir})",
  "browser.xrefTo": "References to this",
  "browser.xrefFrom": "This references",
  "browser.xrefNone": "No references",
  "browser.sessionClose": "Close session",
  "browser.showMore": "Show more ({n} lines left)",
  "browser.stats.class": "Class",
  "browser.stats.super": "Superclass",
  "browser.stats.package": "Package",
  "browser.stats.methods": "Methods",
  "browser.stats.fields": "Fields",
  "theme.label": "Theme",
  "theme.auto": "Auto (follow system)",
  "theme.light": "Light",
  "theme.dark": "Dark",
  "dl.title": "Download dexrs binary",
  "dl.phase.resolve": "Resolving latest release…",
  "dl.phase.download": "Downloading {pct} ({got} / {total})",
  "dl.phase.downloadInd": "Downloading {got} (size unknown)",
  "dl.phase.verify": "Verifying SHA256…",
  "dl.phase.extract": "Extracting & installing…",
  "dl.phase.done": "Installed",
  "dl.cancel": "Cancel download",
  "dl.cancelling": "Cancelling…",
  "dl.cancelled": "Download cancelled",
  "cmd.info.desc": "Inspect APK / DEX container info (manifest, multidex, signatures…)",
  "cmd.disasm.desc": "Disassemble to baksmali-compatible smali, with optional DEX code-unit offsets",
  "cmd.decompile.desc": "Decompile to Java / Kotlin with the plugin chain (decrypt / deobfuscate / smart naming)",
  "cmd.unpack.desc": "Unpack: recover stage-2 DEX / JAR artifacts and unpack-report",
  "cmd.export.desc": "Export the whole app to a Java / Kotlin project (deterministic multithreaded output)",
  "cmd.plugins.desc": "List built-in plugins and their -P flags",
  "cmd.eval.name": "eval · advanced",
  "cmd.eval.desc": "Sandboxed eval: method execution, Java probes, JS scripts (free-form args)",
  "field.class.label": "Class (--class, optional; empty = all classes)",
  "field.class.ph": "com.example.Auth",
  "field.offsets.label": "Emit DEX code-unit offsets (--offsets)",
  "field.target.label": "Target language (--target)",
  "field.plugins.label": "Plugins (--plugins)",
  "field.resolve.label": "Inline R.* resource comments (--resolve-resources)",
  "field.preset.label": "Unpack preset (--preset)",
  "field.runidbg.label": "ARM64 co-emulation (--runidbg, requires Linux x86-64 + runidbg)",
  "field.stripped.label": "When Kotlin metadata is stripped (--kotlin-stripped)",
  "field.evalExtra.label": "eval arguments (full; exclude eval and the input file)",
  "field.evalExtra.ph": '--method "Lcom/example/Crypto;->dec(...)" --arg "str:aGVsbG8="',
  "opt.java": "Java",
  "opt.kotlin": "Kotlin (Java fallback)",
  "opt.plugins.all": "All (recommended)",
  "opt.plugins.sd": "string-decrypt · string decryption",
  "opt.plugins.cfg": "cfg-deobf · control-flow deobfuscation",
  "opt.plugins.sn": "smart-naming · smart naming",
  "opt.plugins.none": "No plugins",
  "opt.preset.dexguard": "dexguard",
  "opt.preset.none": "No preset",
};

const DICTS: Record<Lang, Record<string, string>> = {
  "zh-CN": ZH,
  "en-US": EN,
};

const LANG_KEY = "dexrs-gui.lang";

let current: Lang = detectDefault();

function detectDefault(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY) as Lang | null;
    if (saved && saved in DICTS) return saved;
  } catch {
    /* ignore */
  }
  const nav = typeof navigator !== "undefined" ? navigator.language : "zh-CN";
  if (nav.toLowerCase().startsWith("zh")) return "zh-CN";
  return "en-US";
}

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  if (lang in DICTS) {
    current = lang;
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      /* ignore */
    }
  }
}

/** 取词：t("bin.ok", { v: "0.10.1", src: "system PATH" }) */
export function t(key: string, vars?: Record<string, string | number>): string {
  let s = DICTS[current][key] ?? DICTS["en-US"][key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      s = s.replaceAll(`{${k}}`, String(v));
    }
  }
  return s;
}

/** 将翻译应用到静态 DOM：data-i18n（textContent）/ data-i18n-html（innerHTML）/ data-i18n-placeholder / data-i18n-title */
export function applyI18n(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n as string);
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-html]").forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml as string);
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-placeholder]").forEach((el) => {
    el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder as string));
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    el.setAttribute("title", t(el.dataset.i18nTitle as string));
  });
}
