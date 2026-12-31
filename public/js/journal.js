// Companion journal — a lightweight, bounded log of the little things the
// companion gets up to. Entries are generated from real application events
// through deterministic templates (no LLM, ever) and must never contain
// prompt contents, tool output, credentials or session details.
//
// Stored per browser (localStorage), bounded retention (default 60 entries),
// independently clearable without touching the companion's progression.
// Dedupe: identical entries within a gap window are dropped, so multiple tabs
// seeing the same event, or a repeating act, can't flood the log.
const KEY = "piweb-journal";
const MAX_ENTRIES = 60;

let entries = load();

function load() {
  try {
    const j = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(j)) return j.slice(0, MAX_ENTRIES);
  } catch { /* corrupt — start fresh */ }
  return [];
}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(entries)); } catch { /* full/blocked */ }
}

// kind: "act" | "session" | "progress" | "weather" | "decor" | "event"
// text: the finished, template-generated sentence.
export function addJournal(kind, text, { minGapSec = 300 } = {}) {
  if (!kind || !text) return null;
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const last = entries[0];
  if (last && last.k === kind && last.text === text &&
      now - Date.parse(last.t) < minGapSec * 1000) return null;
  const entry = { t: iso, k: kind, text };
  entries.unshift(entry);
  if (entries.length > MAX_ENTRIES) entries.length = MAX_ENTRIES;
  save();
  window.dispatchEvent(new CustomEvent("piweb-journal", { detail: entry }));
  return entry;
}

export function getJournal() { return entries; }

export function clearJournal() {
  entries = [];
  save();
  window.dispatchEvent(new CustomEvent("piweb-journal", { detail: null }));
}

// Another tab logged or cleared: follow it.
window.addEventListener("storage", (e) => {
  if (e.key !== KEY) return;
  entries = load();
  window.dispatchEvent(new CustomEvent("piweb-journal", { detail: null }));
});