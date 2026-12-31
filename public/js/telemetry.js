// Client-side telemetry poller for the companion. Fetches /api/telemetry
// (server-cached, fixed queries) at a gentle rate and only while it can
// matter: companion active, not in focus mode, tab visible. Failures keep
// the last good reading and mark it stale — furniture then shows its
// "unknown" state rather than a false number. No LLM calls, no extra GPU
// work, no monitoring subprocess: one fetch per 30s per visible browser.
import { companionActive } from "./pet.js";
import { getPetMode } from "./petmode.js";

const KEY = "piweb-telemetry-cache";
const POLL_MS = 30_000;

let data = null;
let stale = false;
let timer = null;

function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(KEY));
    if (c && c.ts) { data = c; stale = Date.now() - c.ts > 5 * POLL_MS; }
  } catch { /* corrupt — unknown state */ }
}

export function getTelemetry() { return data; }
export function isTelemetryStale() { return stale; }

async function poll() {
  try {
    const r = await fetch("/api/telemetry", { cache: "no-store" });
    if (!r.ok) throw new Error(String(r.status));
    data = await r.json();
    stale = false;
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* full/blocked */ }
  } catch {
    stale = true;   // keep the last good reading, flagged stale
  }
  window.dispatchEvent(new CustomEvent("piweb-telemetry", { detail: data }));
}

function shouldPoll() {
  try {
    return companionActive() && getPetMode() !== "focus" && document.visibilityState === "visible";
  } catch { return false; }
}

function ensureTimer() {
  const want = shouldPoll();
  if (want && !timer) { poll(); timer = setInterval(poll, POLL_MS); }
  else if (!want && timer) { clearInterval(timer); timer = null; }
}

export function initTelemetry() {
  loadCache();
  ensureTimer();
  document.addEventListener("visibilitychange", ensureTimer);
  window.addEventListener("piweb-petmode", ensureTimer);
  window.addEventListener("piweb-bread", ensureTimer);
  window.addEventListener("piweb-pixel-mode", ensureTimer);
}