// Small notes in the corner for things that happened out of view: a background
// run finishing, a session moving to another device, an action that failed.
import { el } from "./dom.js";

let box = null;
export function toast(text, { kind = "", action, onAction, ms = 8000 } = {}) {
  if (!box) {
    box = el("div"); box.id = "toasts";
    box.setAttribute("role", "status"); box.setAttribute("aria-live", "polite");
    document.body.appendChild(box);
  }
  const t = el("div", `note ${kind}`);
  const close = () => t.remove();
  t.appendChild(el("span", "note-text", text));
  if (action) {
    const b = el("button", "note-action", action); b.type = "button";
    b.onclick = () => { close(); onAction(); };
    t.appendChild(b);
  }
  const x = el("button", "note-close", "✕"); x.type = "button"; x.setAttribute("aria-label", "Dismiss");
  x.onclick = close;
  t.appendChild(x);
  box.appendChild(t);
  while (box.children.length > 4) box.firstChild.remove();
  // stays while it's being read or the tab is hidden
  let left = ms / 500;
  const timer = setInterval(() => {
    if (!t.isConnected) { clearInterval(timer); return; }
    if (document.hidden || t.matches(":hover, :focus-within")) return;
    if (--left <= 0) { clearInterval(timer); close(); }
  }, 500);
  return t;
}
