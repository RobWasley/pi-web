// Run-finished notification. Real Notifications need a secure context — absent
// on LAN http — so the fallback (title flash + short beep, only while the tab
// is hidden) carries the load here; the Notification path kicks in if ever
// served via https/localhost.
import { $, svgIcon } from "./dom.js";
import { app } from "./store.js";

function refreshNotifyBtn() {
  const b = $("#notify-btn");
  b.textContent = "";
  b.appendChild(svgIcon(app.notifyEnabled ? "bell" : "bell-off"));
  b.title = app.notifyEnabled ? "Run-finished notifications on" : "Notify me when a run finishes";
  b.setAttribute("aria-pressed", app.notifyEnabled ? "true" : "false");
}

export function runFinishedNotify() {
  const title = $("#session-title").textContent || "Pi Web";
  if (!("Notification" in window)) return;
  try {
    if (Notification.permission === "granted") new Notification("Pi finished", { body: title });
  } catch { /* non-fatal */ }
  if (!document.hidden) return;
  document.title = "✓ Pi finished";
  setTimeout(() => { document.title = "Pi Web"; }, 8000);
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.frequency.value = 880;
    g.gain.value = 0.05;
    o.start();
    o.stop(ctx.currentTime + 0.15);
  } catch { /* non-fatal */ }
}

export function initNotify() {
  try { app.notifyEnabled = localStorage.getItem("piweb-notify") === "1"; } catch {}
  $("#notify-btn").onclick = async () => {
    app.notifyEnabled = !app.notifyEnabled;
    try { localStorage.setItem("piweb-notify", app.notifyEnabled ? "1" : "0"); } catch {}
    if (app.notifyEnabled && "Notification" in window && Notification.permission === "default") {
      try { await Notification.requestPermission(); } catch { /* non-fatal */ }
    }
    refreshNotifyBtn();
  };
  refreshNotifyBtn();
}
