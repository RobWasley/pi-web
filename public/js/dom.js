// DOM helpers, formatters, and the shared element handles. No app state.
export const $ = (sel) => document.querySelector(sel);
export const messagesEl = $("#messages");
export const emptyHint = $("#empty-hint");
export const input = $("#input");
export const sendBtn = $("#send-btn");
export const stopBtn = $("#stop-btn");
export const steerBtn = $("#steer-btn");
export const queueBtn = $("#queue-btn");
export const sessionListEl = $("#session-list");

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// One labelled control in a settings list
export function settingsRow(label, control) {
  const r = el("label", "set-row");
  r.append(el("span", "set-label", label), control);
  return r;
}

// SVG icon from the index.html sprite (stroke inherits currentColor via .ic)
export function svgIcon(name) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", "ic");
  s.setAttribute("aria-hidden", "true");
  const u = document.createElementNS("http://www.w3.org/2000/svg", "use");
  u.setAttribute("href", `#i-${name}`);
  s.appendChild(u);
  return s;
}

// Icon + label in one element (sprite <svg> + text)
export function withIcon(parent, icon, text) {
  parent.appendChild(svgIcon(icon));
  parent.appendChild(document.createTextNode(" " + text));
}

// Coalesce bursts of renders into one animation frame (streaming text deltas).
// rafPending is shared across calls, so duplicates within one frame are
// dropped; callers pass fns that read an accumulated buffer at run time, so
// the surviving render always shows everything received so far.
let rafPending = false;
export function scheduleRender(fn) {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; fn(); });
}

export function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Clipboard: navigator.clipboard needs a secure context (we're LAN http),
// so fall back to the ancient-but-works execCommand path.
export async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { /* fall through */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = t;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}

// ISO timestamp → "14:32" (today) or "9 Dec 14:32" (older)
export function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return new Date().toDateString() === d.toDateString()
    ? time
    : `${d.getDate()} ${d.toLocaleDateString([], { month: "short" })} ${time}`;
}

export function fmtTokens(n) {
  if (n == null) return "?";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k";
  return String(n);
}

export function fmtDuration(ms) {
  if (!ms) return "0s";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}
