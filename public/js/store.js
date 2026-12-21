// Shared mutable app state. One plain object because ES-module import
// bindings are read-only — modules that reassign state wholesale (state,
// live, queuedPrompts, …) do so through properties on `app`. Values only one
// module touches live in that module instead.
export const app = {
  state: null,              // last /api/state payload
  isBusy: false,            // mirror of the busy flag for keyboard shortcuts
  sidebarTab: "web",        // "web" = web/TUI sessions, "telegram" = bridge sessions
  live: null,               // { msgEl, textEl, toolEls: {} } current streaming assistant message
  pendingAttachments: [],   // [{name, path, mimeType, size, dataBase64}]
  viewerMode: null,         // { path, timer } read-only viewer state
  queuedPrompts: [],        // [{ text, mode: "steer" | "queue" }] mirror of the SDK queues
  compactionNote: null,     // null | { status: "compacting"|"compacted", before, after }
  lastPrompt: null,         // { text, images } for retry-on-error (memory only)
  runStart: null,           // performance.now() at agent_start, for TTFT
  lastTTFT: null,           // measured time-to-first-token of the current run
  notifyEnabled: false,     // run-finished notification toggle (initNotify loads it)
};

// View settings (persisted): expandThink/expandTools = thinking/tool blocks
// open by default, tail = expanded blocks follow streaming output instead of
// sitting at top. Properties are mutated in place, never the object itself,
// so a plain export is safe.
export const viewSettings = { expandThink: false, expandTools: false, tail: false };
try {
  // one-off migration: old combined piweb-view-expand seeds both, unless the new keys exist
  const get = (k) => localStorage.getItem(k);
  const legacy = get("piweb-view-expand") === "1";
  viewSettings.expandThink = get("piweb-view-expand-think") !== null ? get("piweb-view-expand-think") === "1" : legacy;
  viewSettings.expandTools = get("piweb-view-expand-tools") !== null ? get("piweb-view-expand-tools") === "1" : legacy;
  viewSettings.tail = get("piweb-view-tail") === "1";
} catch {}
