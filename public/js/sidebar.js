// Sidebar: session list (pinned + date-grouped), search (local + server-side
// full-transcript), tabs (web/TUI vs Telegram bridge), rename/delete/pin, and
// the mobile show/hide behaviour.
import { $, el, svgIcon, sessionListEl } from "./dom.js";
import { app } from "./store.js";
import { api } from "./api.js";
import { openViewer, viewerExit } from "./viewer.js";
import { openSession } from "./activity.js";
import { toast } from "./toast.js";
import { currentScene } from "./pet.js";

let sessionFilter = "";
let sessionSearchIds = null;   // Set of ids from the server's full-transcript search (null = local filter only)
let searchTimer = null;
let searchToken = 0;

// Pinned sessions: client-side only (localStorage), keyed by session id,
// rendered in their own group at the top in pin order.
const PIN_KEY = "piweb-pinned";
let pinnedIds = [];
try { pinnedIds = JSON.parse(localStorage.getItem(PIN_KEY) || "[]"); } catch { pinnedIds = []; }
function togglePin(id) {
  pinnedIds = pinnedIds.includes(id) ? pinnedIds.filter((x) => x !== id) : [...pinnedIds, id];
  try { localStorage.setItem(PIN_KEY, JSON.stringify(pinnedIds)); } catch {}
  renderSidebar();
}

// Sidebar date grouping: Today / Yesterday / Earlier, bucketed on the local
// date of the session's `modified` timestamp. The list arrives newest-first,
// so Map insertion order gives the right group order even if it ever doesn't.
function sessionBucket(s) {
  if (!s.modified) return "Earlier";
  const d = new Date(s.modified);
  if (isNaN(d)) return "Earlier";
  const now = new Date();
  const ds = d.toDateString();
  if (ds === now.toDateString()) return "Today";
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();
  if (ds === yest) return "Yesterday";
  return "Earlier";
}

// Per-session status glyph (T38): the live session mirrors the companion's
// current scene; the rest show how recently they were touched. The scene
// listener keeps the active row's glyph current without re-rendering the list.
const SCENE_GLYPH = {
  working: { icon: "wrench", cls: "sg-work", title: "Pi is working" },
  talking: { icon: "wrench", cls: "sg-work", title: "Pi is replying" },
  thinking: { icon: "bulb", cls: "sg-think", title: "Pi is thinking" },
  tidy: { text: "✓", cls: "sg-tidy", title: "Compacting — sweeping up" },
  sleep: { text: "zZ", cls: "sg-sleep", title: "The companion is asleep" },
  idle: { text: "●", cls: "sg-idle", title: "Idle" },
};
function setSceneGlyph(span, scene) {
  const g = SCENE_GLYPH[scene] || SCENE_GLYPH.idle;
  span.className = "sess-glyph " + g.cls;
  span.textContent = "";
  if (g.icon) span.appendChild(svgIcon(g.icon));
  else span.textContent = g.text;
  span.title = g.title;
}
function setFreshGlyph(span, s) {
  span.className = "sess-glyph";
  span.textContent = "";
  const { running, finished } = app.state.activity ?? {};
  if (running?.includes(s.id)) { span.classList.add("sg-run"); span.textContent = "●"; span.title = "Running in the background"; return; }
  if (finished?.[s.id]) {
    const bad = finished[s.id] === "error";
    span.classList.add(bad ? "sg-bad" : "sg-done"); span.textContent = bad ? "✗" : "✓";
    span.title = bad ? "Hit an error while you were elsewhere" : "Finished while you were elsewhere"; return;
  }
  const dt = s.modified ? Date.now() - new Date(s.modified).getTime() : Infinity;
  if (dt < 3600e3) { span.classList.add("sg-fresh"); span.textContent = "●"; span.title = "Active recently"; }
  else if (dt < 86400e3) { span.classList.add("sg-old"); span.textContent = "●"; span.title = "Active earlier today"; }
}
window.addEventListener("piweb-scene", (e) => {
  const g = sessionListEl.querySelector(".session-item.active .sess-glyph");
  if (g) setSceneGlyph(g, e.detail.scene);
});

export function renderSidebar() {
  sessionListEl.innerHTML = "";
  let shown = 0;
  const all = [];
  for (const s of app.state?.sessions ?? []) {
    if (!!s.telegram !== (app.sidebarTab === "telegram")) continue; // tab filter
    if (sessionSearchIds) {
      if (!sessionSearchIds.has(s.id)) continue;
    } else if (sessionFilter) {
      const hay = `${s.name || ""} ${s.firstMessage || ""}`.toLowerCase();
      if (!hay.includes(sessionFilter)) continue;
    }
    shown++;
    all.push(s);
  }
  // Pinned first (in pin order), then the usual Today/Yesterday/Earlier groups
  const groups = new Map();
  const pinned = all.filter((s) => pinnedIds.includes(s.id));
  if (pinned.length) groups.set("Pinned", pinned);
  for (const s of all.filter((x) => !pinnedIds.includes(x.id))) {
    const g = sessionBucket(s);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(s);
  }
  for (const [label, items] of groups) {
    sessionListEl.appendChild(el("div", "session-group", label));
    for (const s of items) {
    const isLiveBridge = !!s.telegram && s.path === app.state?.telegram?.bridgePath;
    const item = el("div", "session-item" + (s.id === app.state.sessionId ? " active" : "") + (isLiveBridge ? " live-bridge" : ""));
    item.setAttribute("role", "button"); // keyboard-reachable list item
    item.tabIndex = 0;
    item.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); item.click(); }
    });
    item.appendChild(el("span", "title", s.name || s.firstMessage || "(untitled)"));
    const glyph = el("span", "sess-glyph");
    if (s.id === app.state.sessionId) setSceneGlyph(glyph, currentScene());
    else setFreshGlyph(glyph, s);
    item.appendChild(glyph);
    if (isLiveBridge) {
      const badge = el("span", "live-badge", "● live");
      badge.title = "The live Telegram bridge session — held by the server, not openable here";
      item.appendChild(badge);
    }
    const actions = el("span", "actions");
    if (!isLiveBridge) {
      const pin = el("button", "pin-btn" + (pinnedIds.includes(s.id) ? " pinned" : ""));
      pin.title = pinnedIds.includes(s.id) ? "Unpin" : "Pin to top";
      pin.setAttribute("aria-label", pin.title);
      pin.appendChild(svgIcon("pin"));
      pin.onclick = (ev) => { ev.stopPropagation(); togglePin(s.id); };
      const ren = el("button");
      ren.title = "Rename";
      ren.setAttribute("aria-label", "Rename session");
      ren.appendChild(svgIcon("edit"));
      ren.onclick = async (ev) => {
        ev.stopPropagation();
        const name = prompt("Session name:", s.name || s.firstMessage || "");
        if (!name?.trim()) return;
        try {
          await api("/api/sessions/rename", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: s.id, name }),
          });
        } catch (err) { toast(`Rename failed: ${err.message}`, { kind: "error" }); }
      };
      const del = el("button");
      del.title = "Delete";
      del.setAttribute("aria-label", "Delete session");
      del.appendChild(svgIcon("trash"));
      del.onclick = async (ev) => {
        ev.stopPropagation();
        if (!confirm("Delete this session?")) return;
        try {
          await api(`/api/sessions/${s.id}`, { method: "DELETE" });
        } catch (err) {
          // Held open by another client (a tab on a phone/other browser). Offer a
          // force delete: the server tears that holder's session down first.
          if (err.body?.conflict === "holder" && confirm(
            `${err.message} .\n\nDelete it anyway?${err.body.holder?.busy ? " Its run will be stopped." : ""}`)) {
            try {
              await api(`/api/sessions/${s.id}?force=1`, { method: "DELETE" });
            } catch (err2) { alert(`Delete failed: ${err2.message}`); }
            return;
          }
          alert(`Delete failed: ${err.message}`);
        }
      };
      actions.append(pin, ren, del);
    }
    item.appendChild(actions);
    item.onclick = () => {
      if (isLiveBridge) { openViewer(s); return; } // read-only view, no second session object
      if (s.id !== app.state.sessionId || app.viewerMode) openSession(s.path);
      if (innerWidth <= 700) setSidebar(true); // mobile: tuck sidebar away after picking
    };
    sessionListEl.appendChild(item);
    }
  }
  if (!shown) {
    sessionListEl.appendChild(el("div", "no-matches",
      sessionFilter ? "No matching sessions"
        : app.sidebarTab === "telegram" ? "No Telegram sessions yet — enable the bridge in Settings"
        : "No sessions yet"));
  }
}

// Sidebar tabs: web/TUI sessions vs Telegram bridge sessions
function setSidebarTab(t) {
  app.sidebarTab = t;
  $("#tab-web").classList.toggle("active", t === "web");
  $("#tab-telegram").classList.toggle("active", t === "telegram");
  renderSidebar();
}

export function setSidebar(hidden) {
  document.body.classList.toggle("sidebar-hidden", hidden);
  try { localStorage.setItem("piweb-sidebar-hidden", hidden ? "1" : "0"); } catch {}
}

export function initSidebar() {
  $("#session-search").addEventListener("input", (e) => {
    sessionFilter = e.target.value.trim().toLowerCase();
    renderSidebar();
    const token = ++searchToken;
    clearTimeout(searchTimer);
    if (sessionFilter.length < 2) { sessionSearchIds = null; return; }
    // ≥2 chars: also match against everything ever said in each session (server-side)
    searchTimer = setTimeout(async () => {
      try {
        const r = await api(`/api/sessions/search?q=${encodeURIComponent(sessionFilter)}`);
        if (token !== searchToken) return; // stale response
        sessionSearchIds = new Set(r.ids);
        renderSidebar();
      } catch { /* keep the local filter */ }
    }, 200);
  });

  $("#tab-web").onclick = () => setSidebarTab("web");
  $("#tab-telegram").onclick = () => setSidebarTab("telegram");
  $("#new-chat").onclick = () => {
    viewerExit();
    api("/api/sessions/new", { method: "POST" }).catch((e) => toast(`New chat failed: ${e.message}`, { kind: "error" }));
  };
  $("#sidebar-toggle").onclick = () => setSidebar(!document.body.classList.contains("sidebar-hidden"));
  $("#sidebar-close").onclick = () => setSidebar(true);

  // Sidebar default: hidden on mobile (expand via hamburger), visible on desktop.
  // An explicit user choice (localStorage) wins over the default.
  try {
    const saved = localStorage.getItem("piweb-sidebar-hidden");
    if (saved !== null) document.body.classList.toggle("sidebar-hidden", saved === "1");
    else if (innerWidth <= 700) document.body.classList.add("sidebar-hidden");
  } catch {
    if (innerWidth <= 700) document.body.classList.add("sidebar-hidden");
  }
}
