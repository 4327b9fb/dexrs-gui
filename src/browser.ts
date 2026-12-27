//! 代码浏览器（阶段二 · 本地导出目录浏览）
//!
//! 三栏布局：类树（可折叠 details） | 代码视图（行号 / 语法高亮 / 查找 / 分块渲染） | 信息与静态概要。
//! 数据来源是向导任务（export / decompile / disasm -o 目录）或手动选择的目录。

import { invoke } from "@tauri-apps/api/core";
import { runDexrs, onDexrsOutput } from "./api";
import { save } from "@tauri-apps/plugin-dialog";
import { open } from "@tauri-apps/plugin-dialog";
import { t } from "./i18n";
import { notify } from "./toast";

interface TreeEntry {
  path: string;
  size: number;
}
interface TextFile {
  content: string;
  truncated: boolean;
  size: number;
}

const ROOT_KEY = "dexrs-gui.browserRoot";
const RENDER_CHUNK = 1500; // 分块渲染行数

let root = "";
let entries: TreeEntry[] = [];
let loaded = false;
let dirType = "all"; // 目录模式类型过滤

// ---------- 会话模式状态 ----------
type BrowserMode = "dir" | "session";
let mode: BrowserMode = "dir";
let sessionId = "";
let sessionTarget = "java";
let sessionInput = "";
let evalSessionId: string | null = null;
let sessionProjectId = "";
let sessionCacheDir = "";
let sessionPrefix = ""; // 当前包前缀（点分）
let sessionPkgRoot = ""; // 包根（首个 openProject 的包前缀）
let curDescriptor = "";

// ---------- 方法级面包屑（smali .method 行同步 + 点击回跳） ----------
let curMethod: { name: string; line: number } | null = null;

function methodAtLine(i: number): { name: string; line: number } | null {
  for (let k = i; k >= 0; k--) {
    const m = curLines[k]?.match(/^\s*\.method\s+(?:[^\s]+\s+)*([\w$<>]+)\s*\(/);
    if (m) return { name: m[1], line: k };
  }
  return null;
}

function updateMethodCrumb(): void {
  const path = el<HTMLElement>("nav-crumb-path");
  const old = path.querySelector(".crumb-method");
  if (curMethod) {
    if (old) old.remove();
    const sep = document.createElement("span");
    sep.className = "crumb-sep";
    sep.textContent = "/";
    const crumb = document.createElement("span");
    crumb.className = "crumb link crumb-method";
    crumb.textContent = curMethod.name;
    crumb.title = `@line ${curMethod.line + 1}`;
    crumb.addEventListener("click", () => {
      ensureCodeChunk(chunkOfLine(curMethod!.line));
      const lineEl = el<HTMLElement>("browser-code").querySelector(
        `.code-line[data-i="${curMethod!.line}"]`,
      );
      lineEl?.scrollIntoView({ block: "start" });
    });
    path.appendChild(sep);
    path.appendChild(crumb);
  } else {
    old?.remove();
  }
}

// ---------- 光标符号联动高亮（点击行内 token，同值行高亮） ----------
let hlToken = "";

function extractHlToken(lineText: string): string | null {
  // 优先级：寄存器 > 十六进制字面量 > 字符串内容 > 方法/字段名（出现 ≥2 次才值得联动）
  const m =
    lineText.match(/\b[vp]\d{1,2}\b/) ||
    lineText.match(/0x[0-9a-fA-F]{1,8}\b/) ||
    lineText.match(/"([^"]{2,})"/);
  if (m) return m[0];
  const words = lineText.match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) ?? [];
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  let best: string | null = null;
  for (const [w, c] of counts) {
    if (c >= 2 && (!best || w.length > best.length)) best = w;
  }
  return best;
}

function applyHlToLine(div: HTMLElement, i: number): void {
  if (!hlToken) return;
  if ((curLines[i] ?? "").includes(hlToken)) div.classList.add("sym-hl");
}

function clearHl(): void {
  el<HTMLElement>("browser-code")
    .querySelectorAll(".code-line.sym-hl")
    .forEach((x) => x.classList.remove("sym-hl"));
}

function applyHlAll(): void {
  if (!hlToken) return;
  el<HTMLElement>("browser-code")
    .querySelectorAll<HTMLElement>(".code-line")
    .forEach((div) => {
      const i = Number(div.dataset.i);
      if ((curLines[i] ?? "").includes(hlToken)) div.classList.add("sym-hl");
    });
}

function setHlToken(tok: string | null): void {
  clearHl();
  hlToken = tok ?? "";
  applyHlAll();
}

// ---------- 导航历史（面包屑 + 前进/后退） ----------
let navStack: string[] = [];
let navIdx = -1;
let navFwd: string[] = [];
let navJumping = false;

function classCrumbs(descriptor: string): { label: string; full: string; isClass: boolean }[] {
  const inner = descriptor.slice(1, -1); // com/example/secret/Crypto
  const parts = inner.split("/");
  const out: { label: string; full: string; isClass: boolean }[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    out.push({ label: parts[i], full: parts.slice(0, i + 1).join("."), isClass: false });
  }
  out.push({ label: parts[parts.length - 1] ?? descriptor, full: descriptor, isClass: true });
  return out;
}

function updateNavUI(): void {
  const bar = el<HTMLElement>("nav-crumbs");
  const back = el<HTMLButtonElement>("btn-nav-back");
  const fwd = el<HTMLButtonElement>("btn-nav-fwd");
  const path = el<HTMLElement>("nav-crumb-path");
  show(bar, mode === "session" && navStack.length > 0);
  back.disabled = navIdx <= 0;
  fwd.disabled = navFwd.length === 0;
  const cur = navIdx >= 0 ? navStack[navIdx] : "";
  path.innerHTML = classCrumbs(cur)
    .map((c) =>
      c.isClass
        ? `<span class="crumb cur">${c.label}</span>`
        : `<span class="crumb link" data-pkg="${c.full}">${c.label}</span>`,
    )
    .join('<span class="crumb-sep">/</span>');
  path.querySelectorAll<HTMLElement>(".crumb.link").forEach((elm) => {
    elm.addEventListener("click", () => {
      sessionPrefix = `${elm.dataset.pkg}.`;
      el<HTMLInputElement>("browser-filter").value = "";
      renderSessionTree("");
    });
  });
}

function navBack(): void {
  if (navIdx <= 0) return;
  navFwd.push(navStack[navIdx]);
  navIdx--;
  navJumping = true;
  void openSessionClass(navStack[navIdx]).finally(() => {
    navJumping = false;
    updateNavUI();
  });
}

function navForward(): void {
  const next = navFwd.pop();
  if (!next) return;
  navStack = navStack.slice(0, navIdx + 1);
  navStack.push(next);
  navIdx = navStack.length - 1;
  navJumping = true;
  void openSessionClass(next).finally(() => {
    navJumping = false;
    updateNavUI();
  });
} // 当前查看的类描述符
let xrefDir = "to"; // 当前 xref 方向
let codeKind: "smali" | "ir" | "java" = "smali";
// 已打开类标签（上限 8）
const openTabs: string[] = [];
let activeTab = "";

interface PkgEntry {
  name: string;
  classCount: number;
  methodCount: number;
}
interface SymItem {
  name: string;
  kind?: number;
  location?: { uri: string };
}
interface XrefItem {
  kind: string;
  targetDescriptor: string;
  at: string | null;
}

export async function lspRequest<T>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
  return invoke<T>("session_request", {
    sessionId,
    method,
    params: params as object,
    timeoutMs: timeoutMs ?? null,
  });
}

// 当前打开文件的状态
let curLines: string[] = [];
let curLang = "plain";
let searchHits: number[] = []; // 命中行号
let curHit = -1;

function el<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e as T;
}
function show(target: HTMLElement, on = true): void {
  target.classList.toggle("hidden", !on);
}
function $<T extends HTMLElement>(id: string): T {
  return el<T>(id);
}
function fmtSize(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

// ---------- 语法高亮（按行，转义后按语言关键字包 span） ----------

const JAVA_KW =
  /\b(package|import|public|private|protected|static|final|class|interface|enum|extends|implements|abstract|void|int|long|short|byte|char|boolean|float|double|return|new|this|super|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|throws|null|true|false|instanceof|synchronized|volatile|transient)\b/g;
const SMALI_KW =
  /(^|\s)(\.class|\.super|\.source|\.field|\.method|\.end\s?(method|field|class|annotation)|\.annotation|\.locals|\.param|invoke-\w+|return-\w+|goto|new-instance|sget-\w+|iget-\w+|iput-\w+|const(-\/16|-\/4|-\/high16)?|move(-result|-exception|\w+)?|check-cast|instance-of|array-length|throw|nop)(?=\s|$)/g;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function langOf(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".smali")) return "smali";
  if (lower.endsWith(".java")) return "java";
  if (lower.endsWith(".kt") || lower.endsWith(".kts")) return "java";
  if (lower.endsWith(".xml")) return "xml";
  if (lower.endsWith(".json")) return "json";
  return "plain";
}

function highlightLine(line: string, lang: string): string {
  const html = esc(line);
  if (lang === "java") {
    return html
      .replace(/(&quot;|')(?:[^\\\n]|\\.)*?\1/g, (m) => `<span class="tok-str">${m}</span>`)
      .replace(/\/\/.*$/, (m) => `<span class="tok-cmt">${m}</span>`)
      .replace(JAVA_KW, '<span class="tok-kw">$1</span>')
      .replace(/\b(0x[0-9a-fA-F]+|\d+(\.\d+)?[fFdDlL]?)\b/g, '<span class="tok-num">$1</span>');
  }
  if (lang === "smali") {
    return html
      .replace(/^(\s*)([#;].*)$/, (_m, sp: string, c: string) => `${sp}<span class="tok-cmt">${c}</span>`)
      .replace(SMALI_KW, (_m: string, pre: string, kw: string) => `${pre}<span class="tok-kw">${kw}</span>`)
      .replace(/(\s)([vp]\d+)\b/g, '$1<span class="tok-reg">$2</span>')
      .replace(/(^\s*L[\w$/-]*;)/g, '<span class="tok-str">$1</span>');
  }
  if (lang === "xml") {
    return html
      .replace(/&lt;!--.*?--&gt;/g, (m) => `<span class="tok-cmt">${m}</span>`)
      .replace(/(&lt;\/?)([\w:.-]+)/g, '$1<span class="tok-kw">$2</span>');
  }
  if (lang === "json") {
    return html
      .replace(/"([^"\\]|\\.)*"(?=\s*:)/g, (m) => `<span class="tok-kw">${m}</span>`)
      .replace(/(: )("([^"\\]|\\.)*")/g, '$1<span class="tok-str">$2</span>')
      .replace(/\b(true|false|null)\b/g, '<span class="tok-num">$1</span>');
  }
  return html;
}

// ---------- 树渲染 ----------

interface DirNode {
  dirs: Map<string, DirNode>;
  files: TreeEntry[];
}

function buildTree(list: TreeEntry[]): DirNode {
  const rootNode: DirNode = { dirs: new Map(), files: [] };
  for (const e of list) {
    const parts = e.path.split("/");
    let node = rootNode;
    for (let i = 0; i < parts.length - 1; i++) {
      let child = node.dirs.get(parts[i]);
      if (!child) {
        child = { dirs: new Map(), files: [] };
        node.dirs.set(parts[i], child);
      }
      node = child;
    }
    node.files.push(e);
  }
  return rootNode;
}

function sortedDirs(node: DirNode): [string, DirNode][] {
  return [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

// ---------- 会话模式：包树 / 类 / smali / xref ----------
let sessionAutoExpanded = false;

/** 树底「最近打开」：利用包列表之后的空白，同时是跨包跳转捷径（幂等重建） */
function updateTreeRecent(): void {
  const treeEl = el<HTMLElement>("browser-tree");
  if (mode !== "session") return;
  treeEl.querySelector(".tree-recent")?.remove();
  if (openTabs.length < 2) return;
  const d = document.createElement("details");
  d.className = "tree-recent";
  d.open = openTabs.length > 3;
  const sum = document.createElement("summary");
  sum.className = "tree-file";
  sum.textContent = `🕘 ${t("tree.recent")} (${openTabs.length - 1})`;
  d.appendChild(sum);
  for (const tabDesc of openTabs.slice(1, 7)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tree-file tree-class";
    b.textContent = `↩ ${tabDesc.slice(1, -1).split("/").pop() ?? tabDesc}`;
    b.title = tabDesc;
    b.addEventListener("click", () => void openSessionClass(tabDesc));
    d.appendChild(b);
  }
  treeEl.appendChild(d);
}

function renderSessionTree(filter: string): void {
  const treeEl = el<HTMLElement>("browser-tree");
  treeEl.innerHTML = "";
  el<HTMLElement>("browser-root").textContent = `[${t("browser.sessionMode")}] ${sessionPkgRoot}`;

  // 上一级
  if (sessionPrefix) {
    const back = document.createElement("button");
    back.type = "button";
    back.className = "tree-file";
    back.textContent = t("browser.pkgBack");
    back.addEventListener("click", () => {
      const parts = sessionPrefix.replace(/\.$/, "").split(".");
      parts.pop();
      sessionPrefix = parts.length ? `${parts.join(".")}.` : "";
      el<HTMLInputElement>("browser-filter").value = "";
      renderSessionTree("");
    });
    treeEl.appendChild(back);
  }
  const f = filter.trim().toLowerCase();
  void (async () => {
    try {
      const res = await lspRequest<{ packages: PkgEntry[] }>("dexrs/listPackages", {
        prefix: sessionPrefix || undefined,
        depth: 1,
        limit: 300,
      });
      const pkgs = (res.packages ?? []).filter((p) =>
        f ? p.name.toLowerCase().includes(f) : true,
      );
      for (const pkg of pkgs) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tree-file tree-pkg";
        btn.textContent = `📁 ${pkg.name.split(".").pop() ?? pkg.name}`;
        btn.title = `${pkg.name} · ${t("browser.pkgClassCount", { n: String(pkg.classCount) })}`;
        btn.addEventListener("click", () => {
          sessionPrefix = `${pkg.name}.`;
          el<HTMLInputElement>("browser-filter").value = "";
          renderSessionTree(el<HTMLInputElement>("browser-filter").value);
        });
        treeEl.appendChild(btn);
      }
      // 首次渲染只有顶层包 → 就地展开第一个包（包列表保留，类缩进显示在下方），
      // 填充空白但不替用户做导航决定（不改变 sessionPrefix / 层级状态）
      if (!sessionAutoExpanded && !sessionPrefix && pkgs.length > 0) {
        sessionAutoExpanded = true;
        try {
          const firstSyms = await lspRequest<SymItem[]>("workspace/symbol", {
            query: pkgs[0].name.replace(/\./g, "/"),
          });
          const descs = (firstSyms ?? [])
            .map((sym) => descriptorFromUri(sym.location?.uri) ?? (isClassDescriptor(sym.name) ? sym.name : null))
            .filter((d): d is string => d !== null)
            .slice(0, 12);
          if (descs.length > 0) {
            const dv = document.createElement("div");
            dv.className = "tree-expander";
            dv.textContent = `└ ${pkgs[0].name.split(".").pop() ?? pkgs[0].name}`;
            treeEl.appendChild(dv);
            for (const desc of descs) {
              const b = document.createElement("button");
              b.type = "button";
              b.className = "tree-file tree-class tree-indent";
              b.textContent = `🅒 ${desc.slice(1, -1).split("/").pop() ?? desc}`;
              b.title = desc;
              b.dataset.descriptor = desc;
              b.addEventListener("click", () => {
                void openSessionClass((b as HTMLElement).dataset.descriptor ?? "");
              });
              treeEl.appendChild(b);
            }
          }
        } catch {
          /* 展开失败不影响包列表 */
        }
      }
      // 当前包下的类（workspace/symbol；查询用斜杠路径形式匹配描述符子串）
      const q = sessionPrefix.replace(/\.$/, "");
      if (q) {
        const syms = await lspRequest<SymItem[]>("workspace/symbol", {
          query: q.replace(/\./g, "/"),
        });
        let classCount = 0;
        for (const sym of syms ?? []) {
          const desc = descriptorFromUri(sym.location?.uri) ?? (isClassDescriptor(sym.name) ? sym.name : null);
          if (!desc) continue;
          classCount++;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "tree-file tree-class";
          btn.textContent = `🅒 ${desc.slice(1, -1).split("/").pop() ?? desc}`;
          btn.title = desc;
          btn.dataset.descriptor = desc;
          btn.addEventListener("click", () => {
            void openSessionClass((btn as HTMLElement).dataset.descriptor ?? "");
          });
          treeEl.appendChild(btn);
        }
        if (classCount === 0 && treeEl.querySelectorAll(".tree-pkg").length === 0) {
          treeEl.innerHTML = `<div class="browser-empty hint">${t("search.noResult")}</div>`;
        }
      }
      if (treeEl.querySelectorAll(".tree-file").length === 0) {
        treeEl.innerHTML = `<div class="browser-empty hint">${t("browser.noMatch")}</div>`;
      }
      updateTreeRecent();
    } catch (err) {
      treeEl.innerHTML = `<div class="browser-empty hint">${t("browser.loadFail", { err: String(err) })}</div>`;
    }
  })();
}

/** 形如 Lcom/foo/Bar; 的类描述符校验 */
function isClassDescriptor(v: string | undefined | null): boolean {
  return !!v && /^L[A-Za-z0-9_$/\-]+;$/.test(v);
}

/** 从符号 location.uri（缓存源码路径）确定性推导类描述符；无法推导返回 null */
function descriptorFromUri(uri: string | undefined | null): string | null {
  if (!uri || !sessionCacheDir || !sessionProjectId) return null;
  let p = uri;
  if (p.startsWith("file://")) {
    try {
      p = decodeURIComponent(p.slice("file://".length));
    } catch {
      p = p.slice("file://".length);
    }
  }
  p = p.replace(/\\/g, "/").replace(/^\/+/, "");
  const prefix = `${sessionCacheDir.replace(/[\\/]+$/, "").replace(/\\/g, "/")}/v1/projects/${sessionProjectId}/src/`.replace(/^\/+/, "");
  if (!p.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const rel = p.slice(prefix.length);
  if (!/\.(java|kt)$/i.test(rel)) return null;
  const cls = rel.replace(/\.(java|kt)$/i, "").replace(/\\/g, "/");
  return isClassDescriptor(`L${cls};`) ? `L${cls};` : null;
}

/** 方法描述符 → 所属类描述符 */
function classOfDescriptor(desc: string): string {
  const cls = desc.split("->")[0] ?? desc;
  return cls.replace(/@.*$/, "");
}

function addTab(descriptor: string): void {
  if (!openTabs.includes(descriptor)) {
    openTabs.push(descriptor);
    if (openTabs.length > 8) openTabs.shift();
    updateTreeRecent();
  }
  activeTab = descriptor;
  renderTabs();
}

function closeTab(descriptor: string): void {
  const i = openTabs.indexOf(descriptor);
  if (i < 0) return;
  openTabs.splice(i, 1);
  if (activeTab === descriptor) {
    const next = openTabs[Math.min(i, openTabs.length - 1)];
    activeTab = "";
    renderTabs();
    if (next) void openSessionClass(next);
    else resetCodeView(), showEmptyCode();
  } else {
    renderTabs();
  }
}

function renderTabs(): void {
  const bar = el<HTMLElement>("code-tabs");
  bar.innerHTML = "";
  show(bar, mode === "session" && openTabs.length > 0);
  for (const d of openTabs) {
    const tab = document.createElement("div");
    tab.className = `code-tab${d === activeTab ? " active" : ""}`;
    const label = document.createElement("span");
    label.className = "code-tab-label";
    label.textContent = d.slice(1, -1).split("/").pop() ?? d;
    label.title = d;
    const x = document.createElement("span");
    x.className = "code-tab-x";
    x.textContent = "×";
    x.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(d);
    });
    tab.append(label, x);
    tab.addEventListener("click", () => {
      if (d !== activeTab) void openSessionClass(d);
    });
    bar.appendChild(tab);
  }
}

function setKindButtons(): void {
  for (const k of ["smali", "ir", "java"] as const) {
    el<HTMLElement>(`code-kind-${k}`).classList.toggle("active", codeKind === k);
  }
}

function classJavaRelPath(descriptor: string): string {
  const ext = sessionTarget === "kotlin" ? "kt" : "java";
  return `${descriptor.replace(/^L/, "").replace(/;$/, "")}.${ext}`;
}

/** Java 视图：didOpen 空文档触发服务端按需反编译写盘，然后轮询读取 */
async function openSessionJava(descriptor: string): Promise<void> {
  const codeEl = el<HTMLElement>("browser-code");
  const rel = classJavaRelPath(descriptor);
  const absPath = `${sessionCacheDir}/v1/projects/${sessionProjectId}/src/${rel}`;
  const uri = `file:///${absPath.replace(/\\/g, "/").replace(/^\/+/, "")}`;
  codeEl.innerHTML = `<span class="tok-cmt">${t("kind.javaWaiting")}</span>`;
  try {
    await invoke("session_notify", {
      sessionId,
      method: "textDocument/didOpen",
      params: {
        textDocument: { uri, languageId: "java", version: 1, text: "" },
      },
    });
  } catch {
    /* 通知失败不阻断轮询（可能已物化） */
  }
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const tf = await invoke<TextFile>("read_source_file", { path: absPath });
      curLang = "java";
      curLines = tf.content.split("\n");
      resetCodeView();
      renderCodeView();
      void renderXrefs();
      return;
    } catch {
      /* 未落盘，继续等 */
    }
  }
  codeEl.innerHTML = `<span class="tok-cmt">${t("kind.javaTimeout")}</span>`;
}

export async function openSessionClass(descriptor: string): Promise<void> {
  const codeEl = el<HTMLElement>("browser-code");
  if (!isClassDescriptor(descriptor)) {
    codeEl.innerHTML = `<span class="tok-cmt">${t("browser.loadFail", { err: descriptor || "?" })}</span>`;
    return;
  }
  curDescriptor = descriptor;
  addTab(descriptor);
  if (!navJumping) {
    navStack = navStack.slice(0, navIdx + 1);
    if (navStack[navIdx] !== descriptor) {
      navStack.push(descriptor);
      navIdx = navStack.length - 1;
      navFwd = [];
    }
  }
  if (mode === "session") updateNavUI();
  if (codeKind === "java") {
    void openSessionJava(descriptor);
    return;
  }
  if (!codeEl.querySelector(".code-skeleton")) {
    codeEl.innerHTML = Array.from({ length: 9 })
      .map(() => `<div class="code-skeleton"><i></i></div>`)
      .join("");
  }
  try {
    const res = await lspRequest<{ text: string }>(
      "dexrs/smali",
      { descriptor, format: codeKind },
      120_000,
    );
    curLang = codeKind === "ir" ? "java" : "smali";
    curLines = (res.text ?? "").split("\n");
    resetCodeView();
    renderCodeView();
    void renderXrefs();
  } catch (err) {
    codeEl.innerHTML = `<span class="tok-cmt">${t("browser.loadFail", { err: String(err) })}</span>`;
  }
}

interface OutlineEntry {
  name?: string;
  descriptor?: string;
  typeDescriptor?: string;
  protoDescriptor?: string;
  hasCode?: boolean;
}

async function renderOutline(infoEl: HTMLElement): Promise<void> {
  let fields: OutlineEntry[] = [];
  let methods: OutlineEntry[] = [];
  try {
    const res = await lspRequest<{ fields?: OutlineEntry[]; methods?: OutlineEntry[] }>(
      "dexrs/outline",
      { descriptor: curDescriptor },
      60_000,
    );
    fields = res.fields ?? [];
    methods = res.methods ?? [];
  } catch {
    /* 大纲失败不影响其余面板 */
  }
  const entry = (e: OutlineEntry, cls: string) =>
    `<button type="button" class="xref-row mono outline-entry ${cls}" data-desc="${e.descriptor ?? ""}">` +
    `${e.name ?? "?"}` +
    (e.protoDescriptor ? ` <span class="xref-at">${e.protoDescriptor}</span>` : "") +
    (e.typeDescriptor ? ` <span class="xref-at">${e.typeDescriptor}</span>` : "") +
    `</button>`;
  const html =
    `<details class="outline-box" open><summary class="info-k">${t("outline.title")}` +
    ` · ${t("outline.methods")} ${methods.length} · ${t("outline.fields")} ${fields.length}</summary>` +
    (methods.length || fields.length
      ? methods.map((m) => entry(m, "outline-method")).join("") +
        fields.map((f) => entry(f, "outline-field")).join("")
      : `<p class="hint">${t("outline.empty")}</p>`) +
    `</details>`;
  infoEl.insertAdjacentHTML("afterbegin", html);
  for (const b of infoEl.querySelectorAll<HTMLButtonElement>(".outline-method")) {
    b.addEventListener("click", () => {
      const d = b.dataset.desc ?? "";
      if (d.includes("->")) void openSessionClass(d); // 方法描述符 → 方法级反汇编
    });
  }
}

let xrefState: { target: string; dir: string; cursor: string | null } | null = null;

function xrefRowHtml(x: XrefItem): string {
  return (
    `<button type="button" class="xref-row mono" data-desc="${x.targetDescriptor}">` +
    `<span class="xref-kind">${x.kind}</span> ${x.targetDescriptor}` +
    (x.at ? ` <span class="xref-at">@${x.at}</span>` : "") +
    `</button>`
  );
}

async function loadMoreXrefs(): Promise<void> {
  const infoEl = el<HTMLElement>("browser-info");
  const box = infoEl.querySelector<HTMLElement>("#xref-rows");
  if (!box || !xrefState?.cursor) return;
  const cursor = xrefState.cursor;
  try {
    const res = await lspRequest<{ items: XrefItem[]; nextCursor?: string | null }>(
      "dexrs/references",
      { target: xrefState.target, direction: xrefState.dir, limit: 80, cursor },
      60_000,
    );
    xrefState.cursor = res.nextCursor ?? null;
    const more = infoEl.querySelector(".xref-more");
    if (more) more.remove();
    box.insertAdjacentHTML("beforeend", (res.items ?? []).map(xrefRowHtml).join(""));
    bindXrefRows(infoEl);
    addXrefMore(infoEl);
  } catch (err) {
    box?.insertAdjacentHTML(
      "beforeend",
      `<p class="hint">${t("browser.loadFail", { err: String(err) })}</p>`,
    );
  }
}

function addXrefMore(infoEl: HTMLElement): void {
  if (!xrefState?.cursor) return;
  const box = infoEl.querySelector<HTMLElement>("#xref-rows");
  if (!box || box.querySelector(".xref-more")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ghost-btn small xref-more";
  btn.textContent = t("search.more");
  btn.addEventListener("click", () => void loadMoreXrefs());
  box.appendChild(btn);
}

function bindXrefRows(infoEl: HTMLElement): void {
  for (const b of infoEl.querySelectorAll<HTMLButtonElement>("#xref-rows .xref-row")) {
    b.addEventListener("click", () => {
      const d = b.dataset.desc ?? "";
      if (d && !d.includes("->")) void openSessionClass(d);
    });
  }
}

// ---------- xref 分组芯片（按 kind 过滤，客户端侧） ----------
function xrefKindChipsHtml(kinds: { kind: string; count: number }[]): string {
  if (kinds.length <= 1) return "";
  return `<div class="chiprow" id="xref-chips">` +
    `<button type="button" class="chip on" data-kind="">${t("xref.all")} (${kinds.reduce((a, k) => a + k.count, 0)})</button>` +
    kinds.map((k) => `<button type="button" class="chip" data-kind="${k.kind}">${k.kind} (${k.count})</button>`).join("") +
    `</div>`;
}

function wireXrefChips(infoEl: HTMLElement): void {
  const chips = infoEl.querySelectorAll<HTMLButtonElement>("#xref-chips .chip");
  if (!chips.length) return;
  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      chips.forEach((c) => c.classList.remove("on"));
      chip.classList.add("on");
      const kind = chip.dataset.kind ?? "";
      infoEl.querySelectorAll<HTMLElement>("#xref-rows .xref-row").forEach((row) => {
        const rowKind = row.querySelector(".xref-kind")?.textContent ?? "";
        row.style.display = !kind || rowKind === kind ? "" : "none";
      });
    });
  });
}

// ---------- 右栏 Tab 化（概要 / xref / 调用图） ----------
type InfoTab = "summary" | "xref" | "calls";
let infoTab: InfoTab = "summary";
let callPathDir: "callee" | "caller" = "callee";
let callPathDepth = 2;

function infoTabsHtml(): string {
  const tabs: { id: InfoTab; label: string }[] = [
    { id: "summary", label: t("info.tabSummary") },
    { id: "xref", label: t("info.tabXref") },
    { id: "calls", label: t("info.tabCalls") },
  ];
  return (
    `<div class="info-tabs">` +
    tabs
      .map(
        (tb) =>
          `<button type="button" class="info-tab${infoTab === tb.id ? " on" : ""}" data-tab="${tb.id}">${tb.label}</button>`,
      )
      .join("") +
    `</div>` +
    `<div id="info-tab-summary" class="${infoTab === "summary" ? "" : "hidden"}"></div>` +
    `<div id="info-tab-xref" class="${infoTab === "xref" ? "" : "hidden"}"></div>` +
    `<div id="info-tab-calls" class="${infoTab === "calls" ? "" : "hidden"}"></div>`
  );
}

function wireInfoTabs(infoEl: HTMLElement): void {
  for (const b of infoEl.querySelectorAll<HTMLButtonElement>(".info-tab")) {
    b.addEventListener("click", () => {
      infoTab = (b.dataset.tab ?? "summary") as InfoTab;
      for (const tb of infoEl.querySelectorAll<HTMLButtonElement>(".info-tab")) {
        tb.classList.toggle("on", tb.dataset.tab === infoTab);
      }
      for (const id of ["summary", "xref", "calls"]) {
        infoEl.querySelector(`#info-tab-${id}`)?.classList.toggle("hidden", id !== infoTab);
      }
    });
  }
}

async function renderXrefs(): Promise<void> {
  const infoEl = el<HTMLElement>("browser-info");
  const rows: [string, string][] = [
    [t("browser.stats.class"), curDescriptor],
  ];
  let xrefs: XrefItem[] = [];
  try {
    const res = await lspRequest<{ items: XrefItem[]; nextCursor?: string | null }>(
      "dexrs/references",
      { target: curDescriptor, direction: xrefDir, limit: 80 },
      60_000,
    );
    xrefs = res.items ?? [];
    xrefState = { target: curDescriptor, dir: xrefDir, cursor: res.nextCursor ?? null };
  } catch {
    xrefState = null;
    /* xref 失败不影响概要展示 */
  }
  const kindCounts = new Map<string, number>();
  for (const x of xrefs) {
    const k = x.kind ?? "?";
    kindCounts.set(k, (kindCounts.get(k) ?? 0) + 1);
  }
  const kinds = [...kindCounts.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count);
  const xrefHtml = xrefs.length
    ? xrefKindChipsHtml(kinds) + `<div id="xref-rows">${xrefs.map(xrefRowHtml).join("")}</div>`
    : `<div id="xref-rows"><p class="hint">${t("browser.xrefNone")}</p></div>`;
  infoEl.innerHTML =
    infoTabsHtml() +
    `<div id="info-tab-summary" class="${infoTab === "summary" ? "" : "hidden"}">` +
    rows
      .map(
        ([k, v]) =>
          `<div class="info-row"><span class="info-k">${k}</span><span class="info-v mono">${v}</span></div>`,
      )
      .join("") +
    `<details class="outline-box" id="string-sites"><summary class="info-k">${t("search.strings")}</summary></details>` +
    `</div>` +
    `<div id="info-tab-xref" class="${infoTab === "xref" ? "" : "hidden"}">` +
    `<div class="xref-head">` +
    `<button type="button" class="ghost-btn small xref-dir ${xrefDir === "to" ? "active" : ""}" data-d="to">${t("browser.xrefTo")}</button>` +
    `<button type="button" class="ghost-btn small xref-dir ${xrefDir === "from" ? "active" : ""}" data-d="from">${t("browser.xrefFrom")}</button>` +
    `</div>` +
    xrefHtml +
    `</div>` +
    `<div id="info-tab-calls" class="${infoTab === "calls" ? "" : "hidden"}"></div>`;
  addXrefMore(infoEl);
  wireInfoTabs(infoEl);
  wireXrefChips(infoEl);
  for (const b of infoEl.querySelectorAll<HTMLButtonElement>(".xref-dir")) {
    b.addEventListener("click", () => {
      xrefDir = b.dataset.d ?? "to";
      void renderXrefs();
    });
  }
  bindXrefRows(infoEl);
  void renderOutline(infoEl);
  renderCallsBlock(infoEl);
}

interface CallSite {
  callerDescriptor?: string;
  calleeDescriptor?: string;
  offset?: string;
  invokeKind?: string;
}

// ---------- 调用链 SVG 可视化 ----------

interface CallSite {
  callerDescriptor?: string;
  calleeDescriptor?: string;
  offset?: string;
  invokeKind?: string;
}

interface CallPath {
  depth?: number;
  steps?: CallSite[];
}

/** 从路径集合构建分层图：层 = 路径步序，节点去重按调用次数加权 */
function buildCallGraph(paths: CallPath[]): { nodes: { id: string; label: string; count: number; layer: number }[]; edges: { from: string; to: string; count: number }[] } {
  const nodes = new Map<string, { id: string; label: string; count: number; layer: number }>();
  const edgeMap = new Map<string, number>();
  for (const p of paths) {
    const steps = p.steps ?? [];
    for (let i = 0; i < steps.length; i++) {
      const a = steps[i].callerDescriptor ?? "?";
      const b = steps[i].calleeDescriptor ?? "?";
      for (const d of [a, b]) {
        if (!nodes.has(d)) {
          nodes.set(d, { id: d, label: shortCallLabel(d), count: 0, layer: i });
        }
      }
      nodes.get(a)!.count++;
      nodes.get(b)!.count++;
      const key = `${a}\u0000${b}`;
      edgeMap.set(key, (edgeMap.get(key) ?? 0) + 1);
      // 层级取最深出现
      const nb = nodes.get(b)!;
      nb.layer = Math.max(nb.layer, i + 1);
    }
  }
  const edges = [...edgeMap.entries()].map(([k, count]) => {
    const [from, to] = k.split("\u0000");
    return { from, to, count };
  });
  return { nodes: [...nodes.values()], edges };
}

function shortCallLabel(descriptor: string): string {
  // Lcom/example/secret/Crypto;->decrypt(...) → Crypto.decrypt
  const m = descriptor.match(/L([^;]+);->([^()]+)/);
  if (!m) return descriptor.slice(0, 22);
  const cls = m[1].split("/").pop() ?? m[1];
  return `${cls}.${m[2]}`;
}

function renderCallGraphSvg(paths: CallPath[]): string {
  const { nodes, edges } = buildCallGraph(paths);
  if (nodes.length === 0) return "";
  // 按层分组布局：每层垂直排列，层间水平推进
  const layers = new Map<number, typeof nodes>();
  for (const n of nodes) {
    const arr = layers.get(n.layer) ?? [];
    arr.push(n);
    layers.set(n.layer, arr);
  }
  const sorted = [...layers.keys()].sort((a, b) => a - b);
  const W = Math.max(560, sorted.length * 170);
  const rowH = 56;
  const maxRows = Math.max(...sorted.map((l) => (layers.get(l) ?? []).length));
  const H = Math.max(200, maxRows * rowH + 40);
  const pos = new Map<string, { x: number; y: number }>();
  sorted.forEach((layer, li) => {
    const arr = layers.get(layer)!;
    // 热点（调用次数高）排前
    arr.sort((a, b) => b.count - a.count);
    arr.forEach((n, ri) => {
      pos.set(n.id, { x: 90 + li * ((W - 180) / Math.max(1, sorted.length - 1 || 1)), y: 30 + ri * rowH });
    });
  });
  const maxEdge = Math.max(...edges.map((e) => e.count), 1);
  const edgeSvg = edges
    .map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return "";
      const hot = e.count === maxEdge;
      const w = 1 + (e.count / maxEdge) * 3.5;
      return `<path class="cgedge${hot ? " hot" : ""}" marker-end="url(#cg-arrow${hot ? "h" : ""})" stroke-width="${w.toFixed(1)}" d="M${a.x} ${a.y} C ${(a.x + b.x) / 2} ${a.y}, ${(a.x + b.x) / 2} ${b.y}, ${b.x} ${b.y}"/>`;
    })
    .join("");
  const maxCount = Math.max(...nodes.map((n) => n.count), 1);
  const nodeSvg = nodes
    .map((n) => {
      const p = pos.get(n.id)!;
      const hot = n.count === maxCount;
      return `<g class="cgnode${hot ? " hot" : ""}" data-desc="${n.id}" transform="translate(${p.x},${p.y})">
        <rect x="-70" y="-16" rx="8" width="140" height="32"/>
        <text y="4" text-anchor="middle">${escapeHtml(n.label)}</text>
        ${hot ? `<text y="-22" text-anchor="middle" class="cg-sub">×${n.count}</text>` : ""}
      </g>`;
    })
    .join("");
  return `<svg class="callgraph" viewBox="0 0 ${W} ${H}" width="100%" style="max-height:${H}px">
    <defs>
      <marker id="cg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="var(--border2)"/></marker>
      <marker id="cg-arrowh" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="var(--accent)"/></marker>
    </defs>
    ${edgeSvg}${nodeSvg}
  </svg>`;
}

function escapeHtml(x: string): string {
  return x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 调用面板：调用点（findCalls）+ 调用链搜索（findCallPath） */
function renderCallsBlock(infoEl: HTMLElement): void {
  const isMethod = curDescriptor.includes("->");
  const targetForFind = isMethod ? undefined : curDescriptor;
  const methodPattern = isMethod ? curDescriptor : undefined;
  const box = infoEl.querySelector<HTMLElement>("#info-tab-calls");
  if (!box) return;
  box.innerHTML =
    `<div class="chiprow">` +
    `<button type="button" class="chip${callPathDir === "callee" ? " on" : ""}" data-dir="callee">${t("calls.dirCallee")}</button>` +
    `<button type="button" class="chip${callPathDir === "caller" ? " on" : ""}" data-dir="caller">${t("calls.dirCaller")}</button>` +
    `<span class="calls-sep"></span>` +
    [2, 3, 4].map((d) => `<button type="button" class="chip${callPathDepth === d ? " on" : ""}" data-depth="${d}">${t("calls.depth", { n: String(d) })}</button>`).join("") +
    `</div>` +
    `<button type="button" id="btn-find-calls" class="ghost-btn small">${t("calls.sites")}</button>` +
    `<div class="calls-path-row">` +
    `<input id="calls-path-to" type="text" placeholder="${t("calls.toPh")}" class="mono" autocomplete="off" />` +
    `<button type="button" id="btn-call-path" class="ghost-btn small">${t("calls.search")}</button>` +
    `</div>` +
    `<div id="calls-result"></div>`;

  const renderSites = (items: CallSite[]): void => {
    const box = infoEl.querySelector<HTMLElement>("#calls-result")!;
    box.innerHTML = items.length
      ? items
          .map(
            (it) =>
              `<button type="button" class="xref-row mono call-site" data-desc="${it.callerDescriptor ?? ""}">` +
              `${it.callerDescriptor ?? ""}${it.offset ? ` <span class="xref-at">@${it.offset}</span>` : ""}` +
              `</button>`,
          )
          .join("")
      : `<p class="hint">${t("calls.none")}</p>`;
    for (const b of box.querySelectorAll<HTMLButtonElement>(".call-site")) {
      b.addEventListener("click", () => {
        const d = b.dataset.desc ?? "";
        if (d) void openSessionClass(classOfDescriptor(d));
      });
    }
  };

  infoEl.querySelector<HTMLButtonElement>("#btn-find-calls")?.addEventListener("click", () => {
    void (async () => {
      try {
        const params: Record<string, unknown> = { limit: 80 };
        if (methodPattern) params.methodPattern = methodPattern;
        else params.classPattern = targetForFind;
        const res = await lspRequest<{ items?: CallSite[] }>("dexrs/findCalls", params, 60_000);
        renderSites(res.items ?? []);
      } catch (err) {
        const box = infoEl.querySelector<HTMLElement>("#calls-result")!;
        box.innerHTML = `<p class="hint">${t("browser.loadFail", { err: String(err) })}</p>`;
      }
    })();
  });

  infoEl.querySelector<HTMLButtonElement>("#btn-call-path")?.addEventListener("click", () => {
    void (async () => {
      const to = infoEl.querySelector<HTMLInputElement>("#calls-path-to")?.value.trim() ?? "";
      const box = infoEl.querySelector<HTMLElement>("#calls-result")!;
      if (!to) return;
      try {
        const res = await lspRequest<{
          paths?: { depth: number; steps: CallSite[] }[];
          visitedNodes?: number;
        }>(
          "dexrs/findCallPath",
          {
            from: callPathDir === "callee" ? curDescriptor : to,
            to: callPathDir === "callee" ? to : curDescriptor,
            maxDepth: callPathDepth,
            maxPaths: 8,
          },
          120_000,
        );
        const paths = res.paths ?? [];
        if (paths.length) {
          const svg = renderCallGraphSvg(paths);
          const list = paths
            .map((p) =>
              p.steps
                .map(
                  (st, idx) =>
                    `<button type="button" class="xref-row mono call-site" data-desc="${st.callerDescriptor ?? ""}">` +
                    `${"· ".repeat(idx)}${st.callerDescriptor ?? ""} → ${st.calleeDescriptor ?? ""} @${st.offset ?? "?"}` +
                    `</button>`,
                )
                .join(""),
            )
            .join("");
          box.innerHTML =
            svg +
            `<details class="outline-box"><summary>${t("calls.textList")}</summary>${list}</details>` +
            (res.visitedNodes ? `<p class="hint">${t("calls.visited", { n: String(res.visitedNodes) })}</p>` : "");
        } else {
          box.innerHTML =
            `<p class="hint">${t("calls.none")}</p>` +
            (res.visitedNodes ? `<p class="hint">${t("calls.visited", { n: String(res.visitedNodes) })}</p>` : "");
        }
        for (const b of box.querySelectorAll<HTMLButtonElement>(".call-site")) {
          b.addEventListener("click", () => {
            const d = b.dataset.desc ?? "";
            if (d) void openSessionClass(classOfDescriptor(d));
          });
        }
        for (const g of box.querySelectorAll<SVGGElement>(".cgnode")) {
          g.addEventListener("click", () => {
            const d = g.dataset.desc ?? "";
            if (d) void openSessionClass(classOfDescriptor(d));
          });
        }
      } catch (err) {
        box.innerHTML = `<p class="hint">${t("browser.loadFail", { err: String(err) })}</p>`;
      }
    })();
  });
}

interface ManifestInfo {
  package?: string;
  versionName?: string;
  versionCode?: number | string;
  minSdk?: number | string;
  targetSdk?: number | string;
  permissions?: string[];
  components?: { name?: string; kind?: string; exported?: boolean }[];
}

async function showManifest(): Promise<void> {
  if (!sessionId) return;
  try {
    const res = await lspRequest<{ manifest?: ManifestInfo | Record<string, unknown> }>(
      "dexrs/manifest",
      {},
      60_000,
    );
    const m = res.manifest;
    if (!m || typeof m !== "object") {
      el<HTMLElement>("browser-code").innerHTML = `<span class="tok-cmt">${t("search.noResult")}</span>`;
      return;
    }
    const rec = m as Record<string, unknown>;
    const lines: string[] = [];
    const pkg = String(rec["package"] ?? rec["pkg"] ?? "");
    const verName = String(rec["versionName"] ?? rec["version_name"] ?? "?");
    const verCode = String(rec["versionCode"] ?? rec["version_code"] ?? "?");
    if (pkg) lines.push(`# ${t("manifest.summary", { pkg, name: verName, code: verCode })}`);
    if (rec["minSdk"] !== undefined) lines.push(`# minSdk=${rec["minSdk"]} targetSdk=${rec["targetSdk"] ?? "?"}`);
    const perms = (rec["permissions"] ?? rec["usesPermissions"]) as string[] | undefined;
    if (perms?.length) {
      lines.push("", `# ${t("manifest.permissions")}`);
      for (const p of perms) lines.push(`uses-permission: ${p}`);
    }
    const comps = (rec["components"] ?? rec["appComponents"]) as ManifestInfo["components"] | undefined;
    if (comps?.length) {
      lines.push("", `# ${t("manifest.components")}`);
      for (const c of comps) {
        lines.push(`${c.kind ?? "component"}: ${c.name ?? "?"}${c.exported ? " [exported]" : ""}`);
      }
    }
    // 兜底：字段名与预期不符时直接铺 JSON
    if (lines.length <= 2) lines.push(JSON.stringify(rec, null, 2));
    curLang = "xml";
    curLines = lines;
    curDescriptor = "";
    resetCodeView();
    renderCodeView();
  } catch (err) {
    el<HTMLElement>("browser-code").innerHTML = `<span class="tok-cmt">${t("browser.loadFail", { err: String(err) })}</span>`;
  }
}

interface EvalArtifactItem {
  kind?: string;
  path?: string;
  size?: number | string;
  base64?: string;
  base64_truncated?: boolean;
}

interface EvalEventItem {
  kind?: string;
  target?: string;
  detail?: string;
  body_size?: number | string;
}

interface EvalMissingEnvItem {
  kind?: string;
  class?: string;
  name?: string;
  descriptor?: string;
  reason?: string;
  suggested_mock?: string;
}

interface EvalReport {
  status?: string;
  value?: unknown;
  threw?: { class?: string; message?: string } | null;
  stackTrace?: string[];
  refusal?: string | null;
  trace?: unknown[];
  mutatedStatics?: unknown[];
  fuelUsed?: string | number;
  missing_env?: EvalMissingEnvItem[];
  captured_artifacts?: EvalArtifactItem[];
  captured_events?: EvalEventItem[];
}

async function ensureEvalSession(): Promise<string> {
  if (evalSessionId) return evalSessionId;
  const res = await lspRequest<{ sessionId?: string }>("dexrs/evalSessionOpen", {}, 120_000);
  evalSessionId = res.sessionId ?? null;
  if (!evalSessionId) throw new Error("evalSessionOpen: no sessionId");
  return evalSessionId;
}

function setEvalStep(n: 1 | 2 | 3): void {
  for (let i = 1; i <= 3; i++) {
    const st = document.getElementById(`estep-${i}`);
    if (!st) continue;
    st.classList.toggle("active", i === n);
    st.classList.toggle("done", i < n);
  }
  const prog = document.getElementById("eval-progress");
  if (prog) show(prog, n === 2);
}

function parseFuelNum(v: string | number | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(String(v).replace(/[_,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function renderEvalFuel(rep: EvalReport): void {
  const box = document.getElementById("eval-fuel");
  if (!box) return;
  const used = parseFuelNum(rep.fuelUsed);
  if (used === null) {
    show(box, false);
    return;
  }
  const maxRaw = $<HTMLInputElement>("eval-max-fuel").value.trim();
  const max = Math.max(parseFuelNum(maxRaw) ?? 0, used, 1);
  const pct = Math.min(100, (used / max) * 100);
  show(box, true);
  const fill = document.getElementById("eval-fuel-fill");
  const num = document.getElementById("eval-fuel-num");
  if (fill) {
    fill.style.width = `${pct}%`;
    fill.style.background = pct > 80 ? "var(--warn)" : "var(--ok)";
  }
  if (num) num.textContent = `${rep.fuelUsed}${maxRaw ? ` / ${maxRaw}` : ""}`;
}

/** trace → 时间线（kind/note 徽标；未知形状回退 JSON 文本） */
function renderEvalTrace(rep: EvalReport): void {
  const box = document.getElementById("eval-trace-box");
  if (!box) return;
  box.innerHTML = "";
  const trace = rep.trace ?? [];
  if (!trace.length) {
    show(box, false);
    return;
  }
  show(box, true);
  const head = document.createElement("div");
  head.className = "trace-head";
  head.textContent = t("eval.traceSteps", { n: String(trace.length) });
  box.appendChild(head);
  const wrap = document.createElement("div");
  wrap.className = "trace-line";
  box.appendChild(wrap);
  for (const item of trace.slice(0, 60)) {
    const row = document.createElement("div");
    row.className = "tstep";
    const rec = (item ?? {}) as Record<string, unknown>;
    // 上游 eval_json.rs trace_entry_to_json: {depth, method, args, outcome}
    const method = typeof rec.method === "string" ? rec.method : typeof rec.target === "string" ? rec.target : "";
    const outcome = typeof rec.outcome === "string" ? rec.outcome : typeof rec.note === "string" ? rec.note : typeof rec.kind === "string" ? rec.kind : "";
    const args = typeof rec.args === "string" ? rec.args : "";
    const depth = typeof rec.depth === "number" ? rec.depth : 0;
    if (!method && !outcome) {
      row.textContent = `  ${JSON.stringify(item)}`;
      row.classList.add("show");
      wrap.appendChild(row);
      continue;
    }
    const badge = outcome
      ? `<span class="tbadge ${/jdk|delegate/i.test(outcome) ? "jdk" : /mock/i.test(outcome) ? "mock" : ""}">${outcome}</span>`
      : "";
    row.innerHTML = `${"&nbsp;".repeat(Math.min(depth, 6) * 2)}${badge}<b>${method || outcome}</b>${args ? `<span style="color:var(--faint)"> (${args})</span>` : ""}`;
    wrap.appendChild(row);
    // 依次浮现
    setTimeout(() => row.classList.add("show"), 60 * wrap.querySelectorAll(".tstep").length);
  }
}

function resetEvalSession(): void {
  evalSessionId = null;
}

function renderEvalReport(rep: EvalReport): string {
  const lines: string[] = [];
  const icon =
    rep.status === "returned" ? "✅" : rep.status === "threw" ? "💥" : rep.status === "refused" ? "🚫" : "•";
  lines.push(`${icon} status: ${rep.status ?? "?"}`);
  if (rep.value !== null && rep.value !== undefined && rep.status === "returned") {
    lines.push(`value: ${JSON.stringify(rep.value, null, 2)}`);
  }
  if (rep.threw) {
    lines.push(`threw: ${rep.threw.class ?? "?"}${rep.threw.message ? ` — ${rep.threw.message}` : ""}`);
  }
  if (rep.refusal) lines.push(`refusal: ${rep.refusal}`);
  if (rep.fuelUsed !== undefined) lines.push(`fuel: ${rep.fuelUsed}`);
  if (rep.stackTrace?.length) lines.push("", "stackTrace:", ...rep.stackTrace.map((f) => `  ${f}`));
  if (rep.mutatedStatics?.length) lines.push("", `mutatedStatics: ${rep.mutatedStatics.length}`);
  if (rep.trace?.length) {
    lines.push("", `trace (${rep.trace.length}):`);
    for (const t of rep.trace.slice(0, 40)) lines.push(`  ${JSON.stringify(t)}`);
    if (rep.trace.length > 40) lines.push(`  … +${rep.trace.length - 40}`);
  }
  if (rep.missing_env?.length) {
    lines.push("", `missing_env (${rep.missing_env.length}):`);
    for (const m of rep.missing_env) {
      lines.push(`  [${m.kind ?? "?"}] ${m.class ?? ""} -> ${m.name ?? ""}${m.reason ? ` — ${m.reason}` : ""}`);
    }
  }
  return lines.join("\n");
}

/** 产物 / 事件 / 建议打桩 的交互区（DOM 构建，避免 JSON 转义问题） */
function renderEvalExtras(rep: EvalReport): void {
  setEvalStep(3);
  renderEvalFuel(rep);
  renderEvalTrace(rep);
  if (rep.status === "returned") notify(t("eval.toastReturned"), "ok");
  else if (rep.status === "threw") notify(t("eval.toastThrew"), "bad");
  else if (rep.status === "refused") notify(t("eval.toastRefused"), "warn");
  const box = el<HTMLElement>("eval-extras");
  box.innerHTML = "";

  // missing_env → 建议打桩一键填入
  const envs = rep.missing_env ?? [];
  if (envs.length) {
    const d = document.createElement("details");
    d.className = "outline-box";
    const sum = document.createElement("summary");
    sum.textContent = `${t("eval.fillMock")} · ${envs.length}`;
    d.appendChild(sum);
    for (const m of envs) {
      const row = document.createElement("div");
      row.className = "eval-mock-row";
      const label = document.createElement("span");
      label.className = "mono hint";
      label.textContent = `${m.class ?? ""} -> ${m.name ?? ""}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ghost-btn small";
      btn.textContent = t("eval.fillMock");
      if (m.suggested_mock) {
        btn.addEventListener("click", () => {
          const ta = el<HTMLTextAreaElement>("eval-mocks");
          let arr: unknown[] = [];
          try {
            const cur = JSON.parse(ta.value || "[]") as unknown;
            if (Array.isArray(cur)) arr = cur;
          } catch {
            /* 覆盖无效内容 */
          }
          try {
            const sug = JSON.parse(m.suggested_mock ?? "") as unknown;
            if (sug && typeof sug === "object") arr.push(sug);
          } catch {
            arr.push({ raw: m.suggested_mock });
          }
          ta.value = JSON.stringify(arr, null, 2);
          btn.textContent = t("eval.mockFilled");
        });
      } else {
        btn.disabled = true;
      }
      row.append(label, btn);
      d.appendChild(row);
    }
    box.appendChild(d);
  }

  // artifacts
  const arts = rep.captured_artifacts ?? [];
  if (arts.length) {
    const d = document.createElement("details");
    d.className = "outline-box";
    d.open = true;
    const sum = document.createElement("summary");
    sum.textContent = `${t("eval.artifacts")} · ${arts.length}`;
    d.appendChild(sum);
    for (const a of arts) {
      const row = document.createElement("div");
      row.className = "eval-mock-row";
      const label = document.createElement("span");
      label.className = "mono hint";
      label.textContent = `${a.kind ?? "?"} · ${a.path ?? "?"} · ${String(a.size ?? "?")}B`;
      row.appendChild(label);
      if (a.base64) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ghost-btn small";
        btn.textContent = t("eval.save");
        btn.addEventListener("click", () => {
          void (async () => {
            try {
              const suggested = (a.path ?? "artifact.bin").split("/").pop() || "artifact.bin";
              const target = await save({
                title: t("eval.save"),
                defaultPath: suggested,
              });
              if (!target) return;
              const bin = atob(a.base64 ?? "");
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              await invoke("save_eval_artifact", { path: target, bytes: Array.from(bytes) });
              btn.textContent = t("eval.saved");
            } catch (err) {
              box.insertAdjacentHTML("beforeend", `<p class="hint">${t("eval.saveFail", { err: String(err) })}</p>`);
            }
          })();
        });
        row.appendChild(btn);
      } else if (a.base64_truncated) {
        const note = document.createElement("span");
        note.className = "hint";
        note.textContent = t("eval.truncatedB64");
        row.appendChild(note);
      }
      d.appendChild(row);
    }
    box.appendChild(d);
  }

  // events 摘要
  const evs = rep.captured_events ?? [];
  if (evs.length) {
    const d = document.createElement("details");
    d.className = "outline-box";
    const sum = document.createElement("summary");
    sum.textContent = `${t("eval.events")} · ${evs.length}`;
    d.appendChild(sum);
    for (const ev of evs.slice(0, 30)) {
      const row = document.createElement("div");
      row.className = "hint mono";
      row.textContent = `[${ev.kind ?? "?"}] ${ev.target ?? ""} ${ev.detail ?? ""}${ev.body_size ? ` (${String(ev.body_size)}B)` : ""}`;
      d.appendChild(row);
    }
    if (evs.length > 30) {
      const more = document.createElement("p");
      more.className = "hint";
      more.textContent = `… +${evs.length - 30}`;
      d.appendChild(more);
    }
    box.appendChild(d);
  }
}

async function runEval(): Promise<void> {
  const out = el<HTMLElement>("eval-result");
  const method = el<HTMLInputElement>("eval-method").value.trim();
  if (!method) {
    out.textContent = t("eval.needMethod");
    return;
  }
  let args: unknown[] = [];
  const rawArgs = el<HTMLTextAreaElement>("eval-args").value.trim();
  if (rawArgs) {
    try {
      const parsed = JSON.parse(rawArgs) as unknown;
      if (!Array.isArray(parsed)) throw new Error("args must be a JSON array");
      args = parsed;
    } catch (err) {
      out.textContent = t("eval.badArgs", { err: String(err) });
      return;
    }
  }
  // 高级参数：预设 / 通配打桩 / 方法打桩
  const presets = [...document.querySelectorAll<HTMLButtonElement>("#eval-presets .chip.active")].map(
    (c) => c.dataset.p ?? "",
  );
  let wildcardMocks: string[] = [];
  const rawWildcard = el<HTMLInputElement>("eval-wildcard").value.trim();
  if (rawWildcard) {
    wildcardMocks = rawWildcard
      .split(",")
      .map((w) => w.trim())
      .filter((w) => w.length > 0);
    const bad = wildcardMocks.find((w) => !/^[A-Za-z0-9_$/.*;]+$/i.test(w));
    if (bad) {
      out.textContent = t("eval.badWildcard", { err: bad });
      return;
    }
  }
  let mocks: unknown[] = [];
  const rawMocks = el<HTMLTextAreaElement>("eval-mocks").value.trim();
  if (rawMocks) {
    try {
      const parsed = JSON.parse(rawMocks) as unknown;
      if (!Array.isArray(parsed)) throw new Error("mocks must be a JSON array");
      mocks = parsed;
    } catch (err) {
      out.textContent = t("eval.badMocks", { err: String(err) });
      return;
    }
  }

  // 数值与 caller / captureCalls / setupCalls / httpMocks / vfsSeeds
  const num = (id: string, label: string): number | undefined => {
    const v = el<HTMLInputElement>(id).value.trim();
    if (!v) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 1) throw new Error(`${label}: ${v}`);
    return n;
  };
  let advanced: Record<string, unknown> = {};
  try {
    const minSdk = el<HTMLInputElement>("eval-min-sdk").value.trim();
    if (minSdk) advanced.minSdk = Number(minSdk);
    const maxFuel = num("eval-max-fuel", "maxFuel");
    if (maxFuel) advanced.maxFuel = maxFuel;
    const maxDepth = num("eval-max-depth", "maxDepth");
    if (maxDepth) advanced.maxDepth = maxDepth;
    const cClass = el<HTMLInputElement>("eval-caller-class").value.trim();
    const cMethod = el<HTMLInputElement>("eval-caller-method").value.trim();
    if (cClass || cMethod) {
      if (!cClass || !cMethod) throw new Error("caller: class + method 必须同时填写");
      advanced.caller = { class: cClass, method: cMethod };
    }
    const rawCapture = el<HTMLInputElement>("eval-capture-calls").value.trim();
    const captureCalls = rawCapture
      ? rawCapture.split(",").map((x) => x.trim()).filter(Boolean)
      : [];
    if (captureCalls.length) advanced.captureCalls = captureCalls;
    const parseArea = (id: string, name: string, check: (v: unknown) => boolean): unknown[] | Record<string, unknown> => {
      const raw = el<HTMLTextAreaElement>(id).value.trim();
      if (!raw) return undefined as unknown as Record<string, unknown>;
      const parsed = JSON.parse(raw) as unknown;
      if (!check(parsed)) throw new Error(name);
      return parsed as unknown[] | Record<string, unknown>;
    };
    const setupCalls = parseArea("eval-setup-calls", "setupCalls", Array.isArray);
    if (setupCalls) advanced.setupCalls = setupCalls;
    const httpMocks = parseArea("eval-http-mocks", "httpMocks", Array.isArray);
    if (httpMocks) advanced.httpMocks = httpMocks;
    const vfsSeeds = parseArea(
      "eval-vfs-seeds",
      "vfsSeeds",
      (v): boolean => v !== null && typeof v === "object" && !Array.isArray(v),
    );
    if (vfsSeeds) advanced.vfsSeeds = vfsSeeds;
  } catch (err) {
    out.textContent = t("eval.badJson", { name: err instanceof Error ? err.message.split(":")[0] : "?", err: String(err) });
    return;
  }

  setEvalStep(2);
  out.textContent = t("eval.running");
  try {
    const sid = await ensureEvalSession();
    const rep = await lspRequest<EvalReport>(
      "dexrs/evalSessionCall",
      {
        sessionId: sid,
        method,
        args,
        traceCalls: el<HTMLInputElement>("eval-trace").checked,
        ...(presets.length ? { presets } : {}),
        ...(wildcardMocks.length ? { wildcardMocks } : {}),
        ...(mocks.length ? { mocks } : {}),
        ...advanced,
      },
      180_000,
    );
    out.textContent = renderEvalReport(rep);
    renderEvalExtras(rep);
  } catch (err) {
    out.textContent = `${t("browser.loadFail", { err: String(err) })}`;
    renderEvalExtras({});
  }
}

async function closeEvalSession(): Promise<void> {
  const out = el<HTMLElement>("eval-result");
  if (!evalSessionId) {
    out.textContent = "";
    return;
  }
  const sid = evalSessionId;
  resetEvalSession();
  try {
    const res = await lspRequest<{ total_calls?: unknown; total_fuel?: unknown }>(
      "dexrs/evalSessionClose",
      { sessionId: sid },
      60_000,
    );
    out.textContent = `closed · calls=${res.total_calls ?? "?"} fuel=${res.total_fuel ?? "?"}`;
  } catch (err) {
    out.textContent = `${t("browser.loadFail", { err: String(err) })}`;
  }
}

function openEvalModal(): void {
  const methodInput = el<HTMLInputElement>("eval-method");
  if (!methodInput.value && curDescriptor.includes("->")) methodInput.value = curDescriptor;
  el<HTMLElement>("eval-result").textContent = evalSessionId ? t("eval.sessionReady") : "";
  show(el<HTMLElement>("eval-modal"), true);
}

// ---------- JS 脚本（CLI 桥接，仅 Unix 平台） ----------
interface EvalScriptPaths {
  script_path: string;
  artifacts_dir: string;
}

let scriptArtifactsDir = "";
let scriptTaskId = "";
let scriptUnlisten: (() => void) | null = null;

async function runEvalScript(): Promise<void> {
  const log = el<HTMLElement>("eval-script-log");
  const code = el<HTMLTextAreaElement>("eval-script-code").value;
  if (!code.trim()) {
    log.textContent = t("eval.needMethod");
    return;
  }
  const btn = el<HTMLButtonElement>("btn-eval-script-run");
  btn.disabled = true;
  log.textContent = t("eval.scriptRunning");
  try {
    const paths = await invoke<EvalScriptPaths>("save_eval_script", { content: code });
    scriptArtifactsDir = paths.artifacts_dir;
    scriptTaskId = `script-${Date.now()}`;
    if (!scriptUnlisten) {
      scriptUnlisten = await onDexrsOutput((e) => {
        if (e.task_id !== scriptTaskId) return;
        log.textContent += e.line + "\n";
        log.scrollTop = log.scrollHeight;
      });
    }
    const outcome = await runDexrs(scriptTaskId, [
      "eval",
      sessionInput,
      "--script",
      paths.script_path,
      "--json",
      "--dump-artifacts",
      paths.artifacts_dir,
    ]);
    log.textContent += t("eval.scriptDone", { code: String(outcome.exit_code ?? "?") }) + "\n";
    const artBtn = el<HTMLButtonElement>("btn-eval-script-artifacts");
    artBtn.hidden = false;
    artBtn.onclick = () => void openOutputDir(scriptArtifactsDir);
  } catch (err) {
    log.textContent += `${t("browser.loadFail", { err: String(err) })}\n`;
  } finally {
    btn.disabled = false;
  }
}

async function initScriptTab(): Promise<void> {
  const box = el<HTMLElement>("eval-script-box");
  const hint = el<HTMLElement>("eval-script-hint");
  try {
    const supported: boolean = (await invoke<unknown>("script_supported")) === true;
    box.hidden = !supported;
    if (!supported) {
      hint.textContent = t("eval.scriptWin");
      return;
    }
  } catch {
    box.hidden = true;
    return;
  }
  hint.textContent = t("eval.scriptPh");
}

/** 主界面「交互分析」入口 */
/** 命令面板：会话内符号模糊搜索（最多 8 条） */
export async function paletteSymbolSearch(
  q: string,
): Promise<{ name: string; descriptor: string }[]> {
  if (!sessionId) return [];
  try {
    const syms = await lspRequest<SymItem[]>("workspace/symbol", { query: q }, 10_000);
    return (syms ?? [])
      .map((sym) => {
        const desc = descriptorFromUri(sym.location?.uri) ?? (isClassDescriptor(sym.name) ? sym.name : null);
        return desc ? { name: sym.name ?? desc, descriptor: desc } : null;
      })
      .filter((x): x is { name: string; descriptor: string } => x !== null)
      .slice(0, 8);
  } catch {
    return [];
  }
}

/** 首页状态栏：是否存在活跃 LSP 会话 */
export function hasActiveSession(): boolean {
  return sessionId !== "";
}

/** 首页状态栏：会话摘要（无会话返回 null） */
export function sessionStatusText(): string | null {
  if (!sessionId) return null;
  return sessionPkgRoot.split(/[\\/]/).pop() ?? sessionPkgRoot;
}

function notifySessionChanged(): void {
  document.dispatchEvent(new CustomEvent("dexrs-gui:session-changed"));
}

export async function openSessionInput(input: string): Promise<void> {
  await openSession(input);
}

async function openSession(input: string): Promise<void> {
  const treeEl = el<HTMLElement>("browser-tree");
  if (sessionId) {
    void invoke("session_close", { sessionId }).catch(() => undefined);
    sessionId = "";
    show(el<HTMLSelectElement>("project-select"), false);
    notifySessionChanged();
  }
  treeEl.innerHTML = `<div class="browser-empty hint">${t("browser.sessionLoading")}</div>`;
  try {
    const targetSel = $<HTMLSelectElement>("session-target");
    const info = await invoke<{
      session_id: string;
      project_id?: string;
      cache_dir?: string;
      target?: string;
      input: string;
    }>("session_open", { input, target: targetSel?.value ?? "java" });
    sessionId = info.session_id;
    sessionInput = info.input ?? "";
    sessionTarget = info.target ?? "java";
    sessionProjectId = info.project_id ?? "";
    sessionCacheDir = info.cache_dir ?? "";
    sessionPkgRoot = info.input;
    sessionPrefix = "";
    xrefDir = "to";
    curDescriptor = "";
    mode = "session";
    show(el<HTMLElement>("session-search"), true);
    show(el<HTMLElement>("code-kind"), true);
    show(el<HTMLElement>("btn-manifest"), true);
    show(el<HTMLElement>("btn-eval"), true);
    show(el<HTMLElement>("tree-type-chips"), false);
    codeKind = "smali";
    setKindButtons();
    sessionAutoExpanded = false;
    navStack = [];
    navIdx = -1;
    navFwd = [];
    openTabs.length = 0;
    activeTab = "";
    renderTabs();
    resetCodeView();
    showEmptyCode();
    renderSessionTree(el<HTMLInputElement>("browser-filter").value);
    void initProjectSwitcher();
    notifySessionChanged();
    notify(t("home.sessionAlive", { n: sessionPkgRoot.split(/[\\/]/).pop() ?? sessionPkgRoot }), "ok");
  } catch (err) {
    treeEl.innerHTML = `<div class="browser-empty hint">${t("browser.sessionOpenFail", { err: String(err) })}</div>`;
    notify(t("browser.sessionOpenFail", { err: String(err).slice(0, 60) }), "bad");
  }
}

function entryType(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".smali")) return "smali";
  if (lower.endsWith(".java") || lower.endsWith(".kt")) return "java";
  if (lower.endsWith(".xml")) return "xml";
  if (/.(png|webp|jpg|jpeg|gif|svg|mp3|ogg|wav|m4a|mp4|ttf|otf|arsc)$/.test(lower)) return "res";
  return "other";
}

function renderTree(filter: string): void {
  if (mode === "session") {
    renderSessionTree(filter);
    return;
  }
  const treeEl = el<HTMLElement>("browser-tree");
  treeEl.innerHTML = "";
  show(el<HTMLElement>("tree-type-chips"), mode === "dir");
  if (!loaded) {
    treeEl.innerHTML = `<div class="browser-empty hint">${t("browser.empty")}</div>`;
    return;
  }
  const f = filter.trim().toLowerCase();
  const list = entries.filter(
    (e) =>
      (f ? e.path.toLowerCase().includes(f) : true) &&
      (dirType === "all" || entryType(e.path.split("/").pop() ?? e.path) === dirType),
  );
  el<HTMLElement>("browser-root").textContent = root;
  if (list.length === 0) {
    treeEl.innerHTML = `<div class="browser-empty hint">${t("browser.noMatch")}</div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  const top = document.createElement("div");
  top.className = "tree-count hint";
  top.textContent = t("browser.items", { n: String(list.length) });
  frag.appendChild(top);

  const node = buildTree(list);
  const buildUl = (n: DirNode, depth: number): HTMLUListElement => {
    const ul = document.createElement("ul");
    ul.className = `tree-ul${depth === 0 ? " root" : ""}`;
    for (const [name, child] of sortedDirs(n)) {
      const li = document.createElement("li");
      const details = document.createElement("details");
      if (depth === 0 || f) details.open = true;
      const summary = document.createElement("summary");
      summary.textContent = `📁 ${name}`;
      summary.className = "tree-dir";
      details.appendChild(summary);
      details.appendChild(buildUl(child, depth + 1));
      li.appendChild(details);
      ul.appendChild(li);
    }
    for (const file of n.files.slice().sort((a, b) => a.path.localeCompare(b.path))) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tree-file";
      btn.textContent = file.path.split("/").pop() ?? file.path;
      btn.title = file.path;
      btn.dataset.path = file.path;
      btn.addEventListener("click", () => {
        void openFile(file.path);
      });
      li.appendChild(btn);
      ul.appendChild(li);
    }
    return ul;
  };
  frag.appendChild(buildUl(node, 0));
  treeEl.appendChild(frag);
}

// ---------- 代码渲染（行号 + 虚拟滚动） ----------

/** 行号 → chunk 序号（纯函数） */
export function chunkOfLine(i: number): number {
  return Math.floor(i / RENDER_CHUNK);
}

/** 视口覆盖的 chunk 范围（含前后缓冲，纯函数） */
export function visibleChunkRange(scrollTop: number, viewportH: number, lineH: number): [number, number] {
  const lh = Math.max(1, lineH);
  const total = Math.max(1, RENDER_CHUNK * lh);
  const first = Math.max(0, Math.floor(scrollTop / total) - 1);
  const last = Math.floor((scrollTop + Math.max(1, viewportH)) / total) + 2;
  return [first, last];
}

/** 某个 chunk 的占位高度（纯函数，剩余行数 × 行高） */
export function chunkGapHeight(chunk: number, totalLines: number, lineH: number): number {
  const start = chunk * RENDER_CHUNK;
  const rows = Math.min(RENDER_CHUNK, totalLines - start);
  return Math.max(0, rows) * Math.max(1, lineH);
}

let chunkEls: (HTMLElement | null)[] = []; // null = 已折叠为占位
let codeLineH = 20; // 运行时测量，单行像素高

function codeTotalChunks(): number {
  return Math.ceil(curLines.length / RENDER_CHUNK) || 0;
}

function buildCodeLine(i: number): HTMLElement {
  const div = document.createElement("div");
  div.className = "code-line";
  div.dataset.i = String(i);
  const ln = document.createElement("span");
  ln.className = "ln";
  ln.textContent = String(i + 1);
  const lc = document.createElement("span");
  lc.className = "lc";
  lc.innerHTML = highlightLine(curLines[i], curLang) || "&nbsp;";
  div.append(ln, lc);
  applyHlToLine(div, i);
  return div;
}

/** 渲染（或恢复）一个 chunk 的行 DOM */
function ensureCodeChunk(ci: number): HTMLElement | null {
  const total = codeTotalChunks();
  if (ci < 0 || ci >= total) return null;
  const codeEl = el<HTMLElement>("browser-code");
  let slot = codeEl.querySelector<HTMLElement>(`.code-chunk[data-c="${ci}"]`);
  if (!slot) {
    slot = document.createElement("div");
    slot.className = "code-chunk";
    slot.dataset.c = String(ci);
    // 插到正确位置（骨架顺序无关紧要，但保持顺序利于滚动条稳定）
    codeEl.appendChild(slot);
  }
  if (chunkEls[ci]) return slot; // 已渲染
  const frag = document.createDocumentFragment();
  const start = ci * RENDER_CHUNK;
  const end = Math.min(start + RENDER_CHUNK, curLines.length);
  for (let i = start; i < end; i++) frag.appendChild(buildCodeLine(i));
  slot.innerHTML = "";
  slot.appendChild(frag);
  chunkEls[ci] = slot;
  return slot;
}

/** 折叠 chunk 为等高占位，控制长文档 DOM 规模 */
function collapseCodeChunk(ci: number): void {
  const codeEl = el<HTMLElement>("browser-code");
  const slot = codeEl.querySelector<HTMLElement>(`.code-chunk[data-c="${ci}"]`);
  if (!slot || !chunkEls[ci]) return;
  const gap = document.createElement("div");
  gap.className = "code-gap";
  gap.style.height = `${chunkGapHeight(ci, curLines.length, codeLineH)}px`;
  slot.innerHTML = "";
  slot.appendChild(gap);
  chunkEls[ci] = null;
}

/** 依据滚动位置渲染可见 chunk、折叠远离 chunk（rAF 节流） */
let virtualScheduled = false;
function scheduleVirtualRender(): void {
  if (virtualScheduled) return;
  virtualScheduled = true;
  requestAnimationFrame(() => {
    virtualScheduled = false;
    const codeEl = el<HTMLElement>("browser-code");
    const total = codeTotalChunks();
    if (total === 0) return;
    const [lo, hi] = visibleChunkRange(codeEl.scrollTop, codeEl.clientHeight, codeLineH);
    for (let c = 0; c < total; c++) {
      if (c >= lo && c <= hi) ensureCodeChunk(c);
      else if (c < lo - 4 || c > hi + 8) collapseCodeChunk(c);
    }
  });
}

/** 重置并重建代码视图骨架，渲染首部 chunk */
function renderCodeView(): void {
  const codeEl = el<HTMLElement>("browser-code");
  codeEl.innerHTML = "";
  chunkEls = new Array(codeTotalChunks()).fill(null);
  if (curLines.length > 0) {
    ensureCodeChunk(0);
    ensureCodeChunk(1);
    const first = codeEl.querySelector<HTMLElement>(".code-line");
    if (first && first.offsetHeight > 0) codeLineH = first.offsetHeight;
    // 用真实行高重建占位高度
    for (let c = 0; c < codeTotalChunks(); c++) {
      if (!chunkEls[c]) collapseCodeChunk(c);
    }
  }
}

function resetCodeView(): void {
  hlToken = "";
  curMethod = null;
  if (el<HTMLElement>("nav-crumb-path").querySelector(".crumb-method")) {
    el<HTMLElement>("nav-crumb-path").querySelector(".crumb-method")!.remove();
  }
  searchHits = [];
  curHit = -1;
  el<HTMLElement>("code-search-count").textContent = "";
  (el<HTMLInputElement>("code-search") as HTMLInputElement).value = "";
}

// ---------- 文件内查找 ----------

function runSearch(): void {
  const q = (el<HTMLInputElement>("code-search") as HTMLInputElement).value;
  const countEl = el<HTMLElement>("code-search-count");
  if (!q || !curLines.length) {
    searchHits = [];
    curHit = -1;
    countEl.textContent = "";
    return;
  }
  const needle = q.toLowerCase();
  searchHits = [];
  for (let i = 0; i < curLines.length; i++) {
    if (curLines[i].toLowerCase().includes(needle)) searchHits.push(i);
  }
  if (searchHits.length === 0) {
    countEl.textContent = "0 / 0";
    curHit = -1;
    return;
  }
  curHit = 0;
  updateSearchPos();
}

function updateSearchPos(): void {
  const countEl = el<HTMLElement>("code-search-count");
  if (searchHits.length === 0 || curHit < 0) {
    countEl.textContent = "";
    return;
  }
  countEl.textContent = `${curHit + 1} / ${searchHits.length}`;
  // 确保命中行所在 chunk 已渲染
  ensureCodeChunk(chunkOfLine(searchHits[curHit]));
  const lineEl = el<HTMLElement>("browser-code").querySelector(
    `.code-line[data-i="${searchHits[curHit]}"]`,
  );
  if (lineEl) {
    lineEl.scrollIntoView({ block: "center" });
    lineEl.classList.add("search-hit");
    setTimeout(() => lineEl.classList.remove("search-hit"), 1200);
  }
}

function searchStep(delta: number): void {
  if (searchHits.length === 0) return;
  curHit = (curHit + delta + searchHits.length) % searchHits.length;
  updateSearchPos();
}

// ---------- 静态概要（右栏） ----------

function computeStats(rel: string, tf: TextFile, lang: string): [string, string][] {
  const rows: [string, string][] = [
    [t("browser.file"), rel.split("/").pop() ?? rel],
    [t("browser.type"), lang],
    [t("browser.size"), fmtSize(tf.size)],
    [t("browser.lines"), String(curLines.length)],
  ];
  if (lang === "smali") {
    const cls = curLines.find((l) => /^\.class\s/.test(l.trim()));
    const sup = curLines.find((l) => /^\.super\s/.test(l.trim()));
    const methods = curLines.filter((l) => /^\s*\.method\s/.test(l)).length;
    const fields = curLines.filter((l) => /^\s*\.field\s/.test(l)).length;
    if (cls) {
      const m = cls.trim().match(/L([^;]+);/);
      if (m) rows.push([t("browser.stats.class"), m[1].split("/").pop() ?? m[1]]);
    }
    if (sup) {
      const m = sup.trim().match(/L([^;]+);/);
      if (m) rows.push([t("browser.stats.super"), m[1].split("/").pop() ?? m[1]]);
    }
    rows.push([t("browser.stats.methods"), String(methods)]);
    rows.push([t("browser.stats.fields"), String(fields)]);
  } else if (lang === "java") {
    const pkg = curLines.find((l) => /^\s*package\s/.test(l));
    if (pkg) rows.push([t("browser.stats.package"), pkg.replace(/^\s*package\s+/, "").replace(/;.*$/, "")]);
    const decl = curLines.find((l) => /\b(class|interface|enum)\s+\w+/.test(l));
    if (decl) {
      const m = decl.match(/\b(class|interface|enum)\s+(\w+)/);
      if (m) rows.push([t("browser.stats.class"), m[2]]);
    }
  }
  return rows;
}

// ---------- 文件加载 ----------

async function openFile(rel: string): Promise<void> {
  for (const b of el<HTMLElement>("browser-tree").querySelectorAll(".tree-file.active")) {
    b.classList.remove("active");
  }
  const active = el<HTMLElement>("browser-tree").querySelector(
    `.tree-file[data-path="${CSS.escape(rel)}"]`,
  );
  if (active) active.classList.add("active");

  const abs = `${root.replace(/[\\/]+$/, "")}/${rel}`;
  const codeEl = el<HTMLElement>("browser-code");
  let tf: TextFile;
  try {
    tf = await invoke<TextFile>("read_source_file", { path: abs });
  } catch (err) {
    codeEl.innerHTML = `<span class="tok-cmt">${t("browser.loadFail", { err: String(err) })}</span>`;
    el<HTMLElement>("browser-info").innerHTML = "";
    return;
  }
  curLang = langOf(rel);
  curLines = tf.content.split("\n");
  if (tf.truncated) curLines.push(`… ${t("browser.truncated")}`);
  resetCodeView();
  const rep = maybeUnpackReport(rel, tf.content);
  if (rep) {
    show(el<HTMLElement>("browser-code"), false);
    renderUnpackReport(rep, tf.content);
    return;
  }
  hideUnpackPanel();
  show(el<HTMLElement>("browser-code"), true);
  renderCodeView();
  renderInfo(rel, tf);
}

// ---------- unpack-report.json 结构化视图 ----------

interface UnpackDexRow {
  index?: number | string;
  kind?: string;
  path?: string;
  dumped_path?: string;
  size?: number | string;
  sha256?: string;
  dex_version?: string;
  class_count?: number | string;
  method_count?: number | string;
  string_count?: number | string;
}

interface UnpackPhase {
  method?: string;
  status?: string;
  threw_class?: string;
  threw_message?: string;
  refusal?: string;
  stack_trace?: string[];
  fuel_used?: number | string;
}

interface UnpackReport {
  package_name?: string | null;
  application_class?: string;
  app_component_factory?: string | null;
  entry_methods?: string[];
  status?: string;
  threw_class?: string | null;
  threw_message?: string | null;
  refusal?: string | null;
  phases?: UnpackPhase[];
  fuel_used?: number | string;
  recovered_dexes?: UnpackDexRow[];
  captured_artifacts?: EvalArtifactItem[];
  captured_events?: EvalEventItem[];
  missing_env?: EvalMissingEnvItem[];
}

function maybeUnpackReport(rel: string, content: string): UnpackReport | null {
  if (!rel.replace(/\\/g, "/").endsWith("unpack-report.json")) return null;
  try {
    const parsed = JSON.parse(content) as UnpackReport;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.recovered_dexes)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function hideUnpackPanel(): void {
  show(el<HTMLElement>("unpack-panel"), false);
}

// ---------- 会话内多项目切换（dexrs/listProjects + dexrs/openProject） ----------

interface ProjectSummary {
  projectId?: string;
  name?: string;
  inputPath?: string;
  inputKind?: string;
  target?: string;
  dexCount?: number;
  classCount?: number;
}

/** 会话打开后探测：多于一个项目时显示切换下拉。失败静默（上游能力差异）。 */
async function initProjectSwitcher(): Promise<void> {
  const sel = el<HTMLSelectElement>("project-select");
  sel.innerHTML = "";
  show(sel, false);
  try {
    const res = await lspRequest<{ projects?: ProjectSummary[] }>("dexrs/listProjects", {}, 20_000);
    const projects = res.projects ?? [];
    if (projects.length <= 1) return;
    for (const pr of projects) {
      const opt = document.createElement("option");
      opt.value = pr.inputPath ?? "";
      opt.textContent = `${pr.name ?? pr.inputPath ?? "?"} · ${pr.target ?? "java"}`;
      sel.appendChild(opt);
    }
    sel.value = sessionInput;
    if (!sel.value && sel.options.length) sel.selectedIndex = 0;
    sel.title = t("projects.switch");
    sel.onchange = () => void switchSessionProject(sel.value);
    show(sel, true);
  } catch {
    /* 上游不支持 listProjects 时静默隐藏 */
  }
}

/** 切换到守护进程内的另一个项目：openProject → 重置树。 */
async function switchSessionProject(path: string): Promise<void> {
  if (!path || !sessionId) return;
  const treeEl = el<HTMLElement>("browser-tree");
  try {
    const res = await lspRequest<{ projectId?: string; name?: string; target?: string }>(
      "dexrs/openProject",
      { path },
      120_000,
    );
    sessionProjectId = res.projectId ?? "";
    sessionInput = path;
    sessionPkgRoot = path;
    sessionPrefix = "";
    xrefDir = "to";
    curDescriptor = "";
    el<HTMLElement>("browser-root").textContent = `[${t("browser.sessionMode")}] ${sessionPkgRoot}`;
    el<HTMLInputElement>("browser-filter").value = "";
    openTabs.length = 0;
    activeTab = "";
    renderTabs();
    resetCodeView();
    showEmptyCode();
    renderSessionTree("");
  } catch (err) {
    treeEl.innerHTML = `<div class="browser-empty hint">${t("browser.loadFail", { err: String(err) })}</div>`;
  }
}

function unpackSummaryRow(k: string, v: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "info-row";
  const kk = document.createElement("span");
  kk.className = "info-k";
  kk.textContent = k;
  const vv = document.createElement("span");
  vv.className = "info-v mono";
  vv.textContent = v;
  row.append(kk, vv);
  return row;
}

function unpackTable(rows: string[], headers: string[], cells: string[][]): HTMLElement {
  const box = document.createElement("div");
  box.className = "outline-box";
  const sum = document.createElement("summary");
  sum.textContent = `${rows[0]} · ${rows.length > 1 ? "" : "0"}`;
  box.appendChild(sum);
  if (cells.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "—";
    box.appendChild(p);
    return box;
  }
  sum.textContent = `${rows[0]} · ${cells.length}`;
  const table = document.createElement("table");
  table.className = "unpack-table";
  const thead = document.createElement("thead");
  const trh = document.createElement("tr");
  for (const h of headers) {
    const th = document.createElement("th");
    th.textContent = h;
    trh.appendChild(th);
  }
  thead.appendChild(trh);
  table.appendChild(thead);
  const tbody = document.createElement("tbody");
  for (const row of cells) {
    const tr = document.createElement("tr");
    for (const c of row) {
      const td = document.createElement("td");
      td.textContent = c;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  box.appendChild(table);
  return box;
}

function unpackList(title: string, lines: string[], open = false): HTMLElement {
  const box = document.createElement("details");
  box.className = "outline-box";
  if (open) box.open = true;
  const sum = document.createElement("summary");
  sum.textContent = `${title} · ${lines.length}`;
  box.appendChild(sum);
  for (const line of lines) {
    const p = document.createElement("p");
    p.className = "hint mono";
    p.textContent = line;
    box.appendChild(p);
  }
  if (lines.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "—";
    box.appendChild(p);
  }
  return box;
}

function statusBadge(status?: string): HTMLElement {
  const span = document.createElement("span");
  span.className = `status-badge status-${status === "returned" ? "ok" : status === "threw" ? "fail" : "warn"}`;
  span.textContent = status ?? "?";
  return span;
}

function renderUnpackReport(rep: UnpackReport, raw: string): void {
  const panel = el<HTMLElement>("unpack-panel");
  panel.innerHTML = "";
  show(panel, true);

  // 顶部：标题 + 切换原始 JSON
  const head = document.createElement("div");
  head.className = "flex items-center gap-3 px-1";
  const title = document.createElement("h3");
  title.textContent = t("unpack.title");
  head.appendChild(title);
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "ghost-btn small";
  toggle.textContent = t("unpack.raw");
  toggle.addEventListener("click", () => {
    const codeShown = el<HTMLElement>("browser-code").classList.contains("hidden");
    if (codeShown) {
      show(el<HTMLElement>("browser-code"), false);
      show(panel, true);
      toggle.textContent = t("unpack.raw");
    } else {
      show(panel, false);
      show(el<HTMLElement>("browser-code"), true);
      renderCodeView();
      toggle.textContent = t("unpack.parsed");
    }
  });
  head.appendChild(toggle);
  panel.appendChild(head);

  // 摘要
  const summary = document.createElement("div");
  summary.className = "outline-box flex flex-col gap-1";
  summary.appendChild(unpackSummaryRow(t("unpack.package"), rep.package_name ?? "—"));
  summary.appendChild(unpackSummaryRow(t("unpack.application"), rep.application_class ?? "—"));
  if (rep.app_component_factory) {
    summary.appendChild(unpackSummaryRow(t("unpack.factory"), rep.app_component_factory));
  }
  const stRow = unpackSummaryRow(t("unpack.status"), "");
  stRow.querySelector(".info-v")?.replaceWith(statusBadge(rep.status));
  summary.appendChild(stRow);
  summary.appendChild(unpackSummaryRow(t("unpack.fuel"), String(rep.fuel_used ?? "—")));
  if (rep.threw_class) {
    summary.appendChild(
      unpackSummaryRow("threw", `${rep.threw_class}${rep.threw_message ? ` — ${rep.threw_message}` : ""}`),
    );
  }
  if (rep.refusal) summary.appendChild(unpackSummaryRow("refusal", rep.refusal));
  panel.appendChild(summary);

  // 入口方法
  panel.appendChild(unpackList(t("unpack.entries"), rep.entry_methods ?? [], true));

  // 前置调用（phases）
  const phaseLines = (rep.phases ?? []).map(
    (ph) => `[${ph.status ?? "?"}] ${ph.method ?? ""} fuel=${ph.fuel_used ?? "?"}${ph.threw_class ? ` threw=${ph.threw_class}` : ""}${ph.refusal ? ` refusal=${ph.refusal}` : ""}`,
  );
  panel.appendChild(unpackList(t("unpack.phases"), phaseLines));

  // 恢复的 DEX 表
  const dexCells = (rep.recovered_dexes ?? []).map((d) => [
    String(d.index ?? ""),
    d.kind ?? "",
    d.path ?? "",
    String(d.size ?? ""),
    String(d.class_count ?? ""),
    String(d.method_count ?? ""),
    String(d.string_count ?? ""),
    d.dex_version ?? "",
  ]);
  panel.appendChild(
    unpackTable(
      [t("unpack.dexes")],
      [t("unpack.index"), t("unpack.kind"), t("unpack.path"), t("unpack.size"), t("unpack.classes"), t("unpack.methods"), t("unpack.strings"), t("unpack.dexVersion")],
      dexCells,
    ),
  );

  // 产物（可保存）
  const arts = rep.captured_artifacts ?? [];
  if (arts.length) {
    const box = document.createElement("details");
    box.className = "outline-box";
    const sum = document.createElement("summary");
    sum.textContent = `${t("unpack.artifacts")} · ${arts.length}`;
    box.appendChild(sum);
    for (const a of arts) {
      const row = document.createElement("div");
      row.className = "eval-mock-row";
      const label = document.createElement("span");
      label.className = "mono hint";
      label.textContent = `${a.kind ?? "?"} · ${a.path ?? "?"} · ${String(a.size ?? "?")}B`;
      row.appendChild(label);
      if (a.base64) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ghost-btn small";
        btn.textContent = t("unpack.save");
        btn.addEventListener("click", () => {
          void (async () => {
            try {
              const target = await save({ title: t("unpack.save"), defaultPath: (a.path ?? "artifact.bin").split("/").pop() || "artifact.bin" });
              if (!target) return;
              const bin = atob(a.base64 ?? "");
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              await invoke("save_eval_artifact", { path: target, bytes: Array.from(bytes) });
              btn.textContent = t("eval.saved");
            } catch (err) {
              panel.insertAdjacentHTML("beforeend", `<p class="hint">${t("eval.saveFail", { err: String(err) })}</p>`);
            }
          })();
        });
        row.appendChild(btn);
      }
      box.appendChild(row);
    }
    panel.appendChild(box);
  }

  // 事件 / 缺失环境
  const evLines = (rep.captured_events ?? []).map(
    (ev) => `[${ev.kind ?? "?"}] ${ev.target ?? ""} ${ev.detail ?? ""}${ev.body_size ? ` (${String(ev.body_size)}B)` : ""}`,
  );
  panel.appendChild(unpackList(t("unpack.events"), evLines));

  const envLines = (rep.missing_env ?? []).map(
    (m) => `[${m.kind ?? "?"}] ${m.class ?? ""} -> ${m.name ?? ""}${m.reason ? ` — ${m.reason}` : ""}${m.suggested_mock ? "  (+mock)" : ""}`,
  );
  panel.appendChild(unpackList(t("unpack.missingEnv"), envLines));

  void raw;
}

function renderInfo(rel: string, tf: TextFile): void {
  const rows = computeStats(rel, tf, curLang);
  el<HTMLElement>("browser-info").innerHTML =
    rows
      .map(
        ([k, v]) =>
          `<div class="info-row"><span class="info-k">${k}</span><span class="info-v mono">${v}</span></div>`,
      )
      .join("") + (tf.truncated ? `<p class="hint warn-hint">${t("browser.truncated")}</p>` : "");
}

// ---------- 会话搜索：字符串 / 符号 / 常量 / 资源 ----------

interface SearchRow {
  label: string;
  sub?: string;
  onClick?: () => void;
}

let searchState: { kind: string; q: string; cursor: string | null } | null = null;

async function showStringSites(item: { value?: string; sites?: { methodDescriptor?: string; at?: string }[] }): Promise<void> {
  const infoEl = el<HTMLElement>("browser-info");
  const sites = item.sites ?? [];
  const box = infoEl.querySelector<HTMLElement>("#string-sites");
  if (!box) return;
  box.innerHTML =
    `<div class="info-row"><span class="info-k">${t("search.strings")}</span><span class="info-v mono">${item.value ?? ""}</span></div>` +
    (sites.length
      ? sites
          .map(
            (st) =>
              `<button type="button" class="xref-row mono" data-desc="${classOfDescriptor(st.methodDescriptor ?? "")}">` +
              `${st.methodDescriptor ?? ""}${st.at ? ` <span class="xref-at">@${st.at}</span>` : ""}</button>`,
          )
          .join("")
      : `<p class="hint">${t("search.noResult")}</p>`);
  for (const b of box.querySelectorAll<HTMLButtonElement>(".xref-row")) {
    b.addEventListener("click", () => {
      const d = b.dataset.desc ?? "";
      if (d.startsWith("L")) void openSessionClass(d);
    });
  }
}

async function fetchSearchPage(
  kind: string,
  q: string,
  cursor: string | null,
): Promise<{ rows: SearchRow[]; nextCursor: string | null }> {
  const rows: SearchRow[] = [];
  let nextCursor: string | null = null;
  if (kind === "strings") {
    const res = await lspRequest<{
      dex_strings?: { items?: { value?: string; sites?: { methodDescriptor?: string; at?: string }[] }[]; nextCursor?: string | null };
      decrypted_strings?: { value?: string; methodDescriptor?: string }[];
    }>(
      "dexrs/searchStrings",
      { query: q, matchMode: "contains", limit: 80, cursor: cursor ?? undefined },
      60_000,
    );
    for (const it of res.dex_strings?.items ?? []) {
      rows.push({
        label: it.value ?? "",
        sub: t("search.sites", { n: String((it.sites ?? []).length) }),
        onClick: () => void showStringSites(it),
      });
    }
    for (const d of res.decrypted_strings ?? []) {
      rows.push({ label: `🔓 ${d.value ?? ""}`, sub: d.methodDescriptor ?? "" });
    }
    nextCursor = res.dex_strings?.nextCursor ?? null;
  } else if (kind === "symbols") {
    const syms = await lspRequest<SymItem[]>("workspace/symbol", { query: q });
    for (const sym of syms ?? []) {
      const desc = descriptorFromUri(sym.location?.uri) ?? (isClassDescriptor(sym.name) ? sym.name : null);
      if (!desc) continue;
      rows.push({ label: sym.name ?? desc, onClick: () => void openSessionClass(desc) });
    }
  } else if (kind === "constants") {
    const isInt = /^-?\d+$/.test(q);
    const params: Record<string, unknown> = isInt ? { value: Number(q) } : { hex: q };
    const res = await lspRequest<{ items?: Record<string, unknown>[]; nextCursor?: string | null }>(
      "dexrs/searchConstants",
      { ...params, limit: 80, cursor: cursor ?? undefined },
      60_000,
    );
    for (const m of res.items ?? []) {
      rows.push({
        label: `${String(m.kind ?? "")} ${String(m.targetDescriptor ?? m.member_desc ?? "")}`,
        sub: typeof m.at === "string" ? `@${m.at}` : undefined,
      });
    }
    nextCursor = res.nextCursor ?? null;
  } else if (kind === "resources") {
    const res = await lspRequest<{ items?: { path?: string; name?: string }[]; nextCursor?: string | null }>(
      "dexrs/searchResources",
      { query: q, limit: 80, cursor: cursor ?? undefined },
      60_000,
    );
    for (const m of res.items ?? []) {
      rows.push({ label: m.path ?? m.name ?? "" });
    }
    nextCursor = res.nextCursor ?? null;
  }
  return { rows, nextCursor };
}

function appendSearchRows(treeEl: HTMLElement, rows: SearchRow[]): void {
  for (const r of rows) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tree-file search-result";
    btn.textContent = r.label + (r.sub ? `  ·  ${r.sub}` : "");
    btn.title = r.label;
    if (r.onClick) btn.addEventListener("click", r.onClick);
    treeEl.appendChild(btn);
  }
}

async function loadMoreSearch(): Promise<void> {
  const treeEl = el<HTMLElement>("browser-tree");
  if (!searchState?.cursor) return;
  const cursor = searchState.cursor;
  try {
    const page = await fetchSearchPage(searchState.kind, searchState.q, cursor);
    searchState.cursor = page.nextCursor;
    appendSearchRows(treeEl, page.rows);
    addLoadMore(treeEl);
    if (!page.nextCursor) searchState.cursor = null;
  } catch (err) {
    treeEl.insertAdjacentHTML("beforeend", `<div class="browser-empty hint">${t("browser.loadFail", { err: String(err) })}</div>`);
  }
}

function addLoadMore(treeEl: HTMLElement): void {
  if (!searchState?.cursor) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ghost-btn small search-more";
  btn.textContent = t("search.more");
  btn.addEventListener("click", () => void loadMoreSearch());
  treeEl.appendChild(btn);
}

/** 组合搜索：字符串 + 符号 + 资源（常量仅在数字/十六进制输入时）并行汇总 */
async function runCombinedSearch(q: string): Promise<void> {
  const treeEl = el<HTMLElement>("browser-tree");
  if (!sessionId) {
    treeEl.innerHTML = `<div class="browser-empty hint">${t("search.needSession")}</div>`;
    return;
  }
  treeEl.innerHTML = "";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "tree-file";
  back.textContent = t("search.back");
  back.addEventListener("click", () => renderSessionTree(""));
  treeEl.appendChild(back);

  const isInt = /^-?\d+$/.test(q);
  const tasks: { kind: string; run: () => Promise<SearchRow[]> }[] = [
    {
      kind: "strings",
      run: async () => {
        const page = await fetchSearchPage("strings", q, null);
        return page.rows.map((r) => ({ ...r, label: `🔤 ${r.label}` }));
      },
    },
    {
      kind: "symbols",
      run: async () => {
        const page = await fetchSearchPage("symbols", q, null);
        return page.rows.map((r) => ({ ...r, label: `🅒 ${r.label}` }));
      },
    },
    {
      kind: "resources",
      run: async () => {
        const page = await fetchSearchPage("resources", q, null);
        return page.rows.map((r) => ({ ...r, label: `📦 ${r.label}` }));
      },
    },
  ];
  if (isInt || /^[0-9a-fA-F]{4,}$/.test(q)) {
    tasks.push({
      kind: "constants",
      run: async () => {
        const page = await fetchSearchPage("constants", q, null);
        return page.rows.map((r) => ({ ...r, label: `🔢 ${r.label}` }));
      },
    });
  }

  const settled = await Promise.allSettled(tasks.map((t) => t.run()));
  const rows: SearchRow[] = [];
  const failed: string[] = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") rows.push(...r.value);
    else failed.push(tasks[i].kind);
  });

  if (rows.length === 0) {
    treeEl.insertAdjacentHTML(
      "beforeend",
      `<div class="browser-empty hint">${t("search.noResult")}</div>`,
    );
    return;
  }
  appendSearchRows(treeEl, rows);
  const total = treeEl.querySelectorAll(".search-result").length;
  treeEl.insertAdjacentHTML(
    "beforeend",
    `<div class="hint search-total">${t("search.combinedTotal", { n: String(total) })}</div>`,
  );
}

async function runSessionSearch(kind: string, q: string): Promise<void> {
  if (kind === "all") {
    await runCombinedSearch(q);
    return;
  }
  const treeEl = el<HTMLElement>("browser-tree");
  if (!sessionId) {
    treeEl.innerHTML = `<div class="browser-empty hint">${t("search.needSession")}</div>`;
    return;
  }
  treeEl.innerHTML = "";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "tree-file";
  back.textContent = t("search.back");
  back.addEventListener("click", () => renderSessionTree(""));
  treeEl.appendChild(back);

  const rows: SearchRow[] = [];
  try {
    if (kind === "strings") {
      const res = await lspRequest<{
        dex_strings?: { items?: { value?: string; sites?: { methodDescriptor?: string; at?: string }[] }[] };
        decrypted_strings?: { value?: string; methodDescriptor?: string }[];
      }>(
        "dexrs/searchStrings",
        { query: q, matchMode: "contains", limit: 80 },
        60_000,
      );
      for (const it of res.dex_strings?.items ?? []) {
        rows.push({
          label: it.value ?? "",
          sub: t("search.sites", { n: String((it.sites ?? []).length) }),
          onClick: () => void showStringSites(it),
        });
      }
      for (const d of res.decrypted_strings ?? []) {
        rows.push({ label: `🔓 ${d.value ?? ""}`, sub: d.methodDescriptor ?? "" });
      }
    } else if (kind === "symbols") {
      const syms = await lspRequest<SymItem[]>("workspace/symbol", { query: q });
      for (const sym of syms ?? []) {
        const desc = descriptorFromUri(sym.location?.uri) ?? (isClassDescriptor(sym.name) ? sym.name : null);
        if (!desc) continue;
        rows.push({ label: sym.name ?? desc, onClick: () => void openSessionClass(desc) });
      }
    } else if (kind === "constants") {
      const isInt = /^-?\d+$/.test(q);
      const params: Record<string, unknown> = isInt ? { value: Number(q) } : { hex: q };
      const res = await lspRequest<{ items?: Record<string, unknown>[] }>(
        "dexrs/searchConstants",
        { ...params, limit: 80 },
        60_000,
      );
      for (const m of res.items ?? []) {
        rows.push({
          label: `${String(m.kind ?? "")} ${String(m.targetDescriptor ?? m.member_desc ?? "")}`,
          sub: typeof m.at === "string" ? `@${m.at}` : undefined,
        });
      }
    } else if (kind === "resources") {
      const res = await lspRequest<{ items?: { path?: string; name?: string }[] }>(
        "dexrs/searchResources",
        { query: q, limit: 80 },
        60_000,
      );
      for (const m of res.items ?? []) {
        rows.push({ label: m.path ?? m.name ?? "" });
      }
    }
  } catch (err) {
    treeEl.innerHTML = `<div class="browser-empty hint">${t("browser.loadFail", { err: String(err) })}</div>`;
    return;
  }

  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "browser-empty hint";
    empty.textContent = t("search.noResult");
    treeEl.appendChild(empty);
    return;
  }
  for (const r of rows) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tree-file search-result";
    btn.textContent = r.label + (r.sub ? `  ·  ${r.sub}` : "");
    btn.title = r.label;
    if (r.onClick) btn.addEventListener("click", r.onClick);
    treeEl.appendChild(btn);
  }
}

function wireKindButtons(): void {
  for (const k of ["smali", "ir", "java"] as const) {
    el<HTMLElement>(`code-kind-${k}`).addEventListener("click", () => {
      if (!sessionId || !curDescriptor) return;
      codeKind = k;
      setKindButtons();
      void openSessionClass(curDescriptor);
    });
  }
}

function wireSessionSearch(): void {
  const go = () => {
    const kind = $<HTMLSelectElement>("session-search-kind").value;
    const q = $<HTMLInputElement>("session-search-q").value.trim();
    if (q) void runSessionSearch(kind, q);
  };
  el<HTMLButtonElement>("session-search-go").addEventListener("click", go);
  el<HTMLInputElement>("session-search-q").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") go();
  });
}

function treeEl(): HTMLElement {
  return el<HTMLElement>("browser-tree");
}

function showEmptyCode(): void {
  el<HTMLElement>("browser-code").innerHTML = `<span class="tok-cmt">${t("browser.noSelection")}</span>`;
  chunkEls = [];
  searchHits = [];
  curHit = -1;
  el<HTMLElement>("browser-info").innerHTML = "";
}

// ---------- 入口 ----------

export async function pickAndLoad(): Promise<void> {
  const picked = await open({ directory: true, multiple: false });
  if (!picked) return;
  await loadRoot(picked as string);
}

export async function loadRoot(dir: string): Promise<void> {
  mode = "dir";
  show(el<HTMLSelectElement>("project-select"), false);
  show(el<HTMLElement>("nav-crumbs"), false);
  navStack = [];
  navIdx = -1;
  navFwd = [];
  show(el<HTMLElement>("tree-type-chips"), true);
  show(el<HTMLElement>("session-search"), false);
  root = dir.replace(/[\\/]+$/, "");
  try {
    entries = await invoke<TreeEntry[]>("list_source_tree", { root });
    loaded = true;
    try {
      localStorage.setItem(ROOT_KEY, root);
    } catch {
      /* ignore */
    }
    el<HTMLElement>("browser-root").textContent = root;
    renderTree(el<HTMLInputElement>("browser-filter").value);
    resetCodeView();
    showEmptyCode();
  } catch (err) {
    loaded = false;
    el<HTMLElement>("browser-root").textContent = "";
    treeEl().innerHTML = `<div class="browser-empty hint">${t("browser.loadFail", { err: String(err) })}</div>`;
  }
}

/** 打开上次的目录（有记录时）；返回是否自动加载 */
export async function openLastIfAny(): Promise<boolean> {
  try {
    const saved = localStorage.getItem(ROOT_KEY);
    if (saved) {
      await loadRoot(saved);
      return loaded;
    }
  } catch {
    /* ignore */
  }
  loaded = false;
  renderTree("");
  showEmptyCode();
  el<HTMLElement>("browser-root").textContent = "";
  return false;
}

export function wireBrowser(): void {
  el<HTMLElement>("browser-code").addEventListener("scroll", () => scheduleVirtualRender());
  for (const chip of document.querySelectorAll<HTMLButtonElement>("#tree-type-chips .chip")) {
    chip.addEventListener("click", () => {
      dirType = chip.dataset.t ?? "all";
      for (const c of document.querySelectorAll("#tree-type-chips .chip")) c.classList.remove("active");
      chip.classList.add("active");
      renderTree(el<HTMLInputElement>("browser-filter").value);
    });
  }
  el<HTMLButtonElement>("btn-open-session").addEventListener("click", () => {
    void (async () => {
      const picked = await open({
        directory: false,
        multiple: false,
        filters: [{ name: "APK / DEX", extensions: ["apk", "dex", "jar"] }],
      });
      if (picked) await openSession(picked as string);
    })();
  });
  el<HTMLButtonElement>("btn-manifest").addEventListener("click", () => void showManifest());
  el<HTMLButtonElement>("btn-eval").addEventListener("click", () => openEvalModal());
  const codeEl2 = el<HTMLElement>("browser-code");
  codeEl2.addEventListener("click", (e) => {
    const line = (e.target as HTMLElement).closest<HTMLElement>(".code-line");
    if (!line) {
      setHlToken(null);
      return;
    }
    const tok = extractHlToken(curLines[Number(line.dataset.i)] ?? "");
    curMethod = curLang === "smali" ? methodAtLine(Number(line.dataset.i)) : null;
    updateMethodCrumb();
    if (!tok || tok === hlToken) {
      setHlToken(null);
      return;
    }
    setHlToken(tok);
  });
  el<HTMLButtonElement>("btn-nav-back").addEventListener("click", () => navBack());
  el<HTMLButtonElement>("btn-nav-fwd").addEventListener("click", () => navForward());
  document.addEventListener("keydown", (e) => {
    if (!sessionId) return;
    if ((e.altKey || e.metaKey) && e.key === "ArrowLeft") {
      e.preventDefault();
      navBack();
    } else if ((e.altKey || e.metaKey) && e.key === "ArrowRight") {
      e.preventDefault();
      navForward();
    }
  });
  document.addEventListener("dexrs-gui:open-eval", () => {
    if (sessionId) openEvalModal();
  });
  el<HTMLButtonElement>("btn-close-eval").addEventListener("click", () => show(el<HTMLElement>("eval-modal"), false));
  el<HTMLButtonElement>("btn-eval-run").addEventListener("click", () => void runEval());
  el<HTMLButtonElement>("btn-eval-close-session").addEventListener("click", () => void closeEvalSession());
  el<HTMLButtonElement>("btn-eval-script-run").addEventListener("click", () => void runEvalScript());
  void initScriptTab();
  for (const chip of document.querySelectorAll<HTMLButtonElement>("#eval-presets .chip")) {
    chip.addEventListener("click", () => chip.classList.toggle("active"));
  }
  el<HTMLButtonElement>("btn-open-export").addEventListener("click", () => void pickAndLoad());
  el<HTMLInputElement>("browser-filter").addEventListener("input", (e) => {
    renderTree((e.target as HTMLInputElement).value);
  });
  el<HTMLInputElement>("code-search").addEventListener("input", runSearch);
  el<HTMLInputElement>("code-search").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") searchStep(e.shiftKey ? -1 : 1);
  });
  el<HTMLButtonElement>("code-search-next").addEventListener("click", () => searchStep(1));
  el<HTMLButtonElement>("code-search-prev").addEventListener("click", () => searchStep(-1));
  wireSessionSearch();
  wireKindButtons();
  renderTree("");
  showEmptyCode();
}

/** 任务完成后用输出目录打开浏览器视图 */
export async function openOutputDir(dir: string): Promise<void> {
  await loadRoot(dir);
  document.dispatchEvent(new CustomEvent("dexrs-gui:switch-view", { detail: "browser" }));
}
