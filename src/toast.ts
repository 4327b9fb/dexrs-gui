/** 三级 Toast：ok（成功）/ warn（截断·降级）/ bad（失败·断连）
 *  规范见 UI/UX 原型 V1 屏 6：非阻塞、右下角、2.6s 自动消失、可手动关闭。 */
type ToastKind = "ok" | "warn" | "bad";

const ICONS: Record<ToastKind, string> = { ok: "✓", warn: "⚠", bad: "✕" };

let host: HTMLElement | null = null;

function ensureHost(): HTMLElement {
  if (!host) {
    host = document.createElement("div");
    host.id = "toast-host";
    document.body.appendChild(host);
  }
  return host;
}

export function notify(msg: string, kind: ToastKind = "ok", ms = 2600): void {
  const box = ensureHost();
  const t = document.createElement("div");
  t.className = `toast toast-${kind}`;
  const ic = document.createElement("span");
  ic.className = "toast-ic";
  ic.textContent = ICONS[kind];
  const tx = document.createElement("span");
  tx.className = "toast-tx";
  tx.textContent = msg;
  const x = document.createElement("button");
  x.type = "button";
  x.className = "toast-x";
  x.textContent = "✕";
  x.setAttribute("aria-label", "dismiss");
  const kill = (): void => {
    t.classList.add("out");
    setTimeout(() => t.remove(), 220);
  };
  x.addEventListener("click", kill);
  t.append(ic, tx, x);
  box.appendChild(t);
  setTimeout(kill, ms);
}
