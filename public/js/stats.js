// Stats row: context-usage bar, compaction/turn/token counts, manual compact.
import { $, fmtTokens } from "./dom.js";
import { app } from "./store.js";
import { api } from "./api.js";
import { renderSidebar } from "./sidebar.js";
import { gameCompact } from "./game.js";
import { setSessionStats } from "./pet.js";
import { resync } from "./apply.js";

function renderStats(stats) {
  setSessionStats(stats); // the diorama reads the session (T35): ctx%, turns, switch detection
  const cu = stats?.contextUsage;
  const wrap = $("#ctx-wrap");
  const fill = $("#ctx-fill");
  if (cu) {
    const pct = cu.percent != null ? cu.percent : 0;
    fill.style.width = Math.min(100, Math.max(0, pct)) + "%";
    $("#ctx-label").textContent = cu.percent != null
      ? `ctx ${Math.round(cu.percent)}% · ${fmtTokens(cu.tokens)}/${fmtTokens(cu.contextWindow)}`
      : "ctx ?";
    wrap.classList.toggle("warn", pct >= 60 && pct < 85);
    wrap.classList.toggle("crit", pct >= 85);
    wrap.title = `Context window: ${fmtTokens(cu.tokens)} of ${fmtTokens(cu.contextWindow)} tokens (${Math.round(pct)}%)`;
  } else {
    fill.style.width = "0%";
    $("#ctx-label").textContent = "ctx ?";
    wrap.classList.remove("warn", "crit");
  }
  const parts = [];
  if (stats?.compactions != null) parts.push(`${stats.compactions} compaction${stats.compactions === 1 ? "" : "s"}`);
  if (stats?.turns != null) parts.push(`${stats.turns} turn${stats.turns === 1 ? "" : "s"}`);
  if (stats?.totalTokens) parts.push(fmtTokens(stats.totalTokens) + " tok");
  $("#stats-meta").textContent = parts.join(" · ");
  // Manual compact button appears once context is getting amber/red and idle
  $("#compact-btn").classList.toggle("hidden", !(cu && cu.percent >= 60 && !app.isBusy));
}

export async function runCompact() {
  const b = $("#compact-btn");
  b.disabled = true;
  b.textContent = "compacting…";
  try {
    await api("/api/compact", { method: "POST" });
    gameCompact();
    // Server broadcasts the new state (compaction changes the projection)
  } catch (e) {
    alert(`Compaction failed: ${e.message}`);
  }
  b.disabled = false;
  b.textContent = "compact";
}

export async function fetchStats() {
  try {
    const st = await api("/api/stats");
    if (app.state && !app.viewerMode && st.sessionId !== app.state.sessionId) { resync(); return; }
    renderStats(st);
    // Refresh sidebar when the session list changed (new session appeared,
    // message counts moved, a title landed) without a full transcript re-render
    if (st.sessions && app.state) {
      const same = st.sessions.length === app.state.sessions.length && st.sessions.every((s, i) => {
        const o = app.state.sessions[i];
        return o && o.id === s.id && o.messageCount === s.messageCount && o.name === s.name;
      });
      if (!same) {
        app.state.sessions = st.sessions;
        renderSidebar();
      }
    }
  } catch { /* non-fatal */ }
}

export function initStats() {
  $("#compact-btn").onclick = runCompact;
}
