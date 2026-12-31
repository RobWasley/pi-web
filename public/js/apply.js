// applyState: the single path from a /api/state payload (initial load, SSE
// "switched" broadcast, reconnect resync, post-exit refresh) to the screen.
import { $ } from "./dom.js";
import { app } from "./store.js";
import { renderSidebar } from "./sidebar.js";
import { renderTranscript } from "./transcript.js";
import { setModelChip, setThinkingChip, currentTitle } from "./chips.js";
import { setBusy } from "./busy.js";
import { forceBottom } from "./scroll.js";
import { fetchStats } from "./stats.js";
import { syncTodosFromState } from "./todos.js";
import { resumeLive } from "./events.js";
import { api } from "./api.js";
import { toast } from "./toast.js";

/** Fetch the real state and show it: this page missed something. */
export const resync = () => api("/api/state").then(applyState).catch(() => {});

let build = null, told = false;
export function applyState(next) {
  if (app.viewerMode) return; // a read-only view is on screen; don't clobber it
  build ??= next.build;
  if (next.build !== build && !told) {
    told = true;
    toast("Pi Web has been updated.", { action: "refresh", onAction: () => location.reload(), ms: 3600e3 });
  }
  app.state = next;
  renderSidebar();
  renderTranscript();
  setModelChip(app.state.model);
  setThinkingChip(app.state.thinkingLevel);
  $("#session-title").textContent = currentTitle();
  $("#ws-path").textContent = app.state.workspace;
  app.live = null;
  if (app.state.busy) resumeLive(app.state.partial);
  setBusy(app.state.busy);
  window.dispatchEvent(new CustomEvent("piweb-state")); // the companion catches up with the real run state
  forceBottom(); // land at the newest message, not the top
  fetchStats();
  syncTodosFromState(); // rebuild the todos widget from message history
}
