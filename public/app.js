// Pi Web frontend — vanilla JS, no build step.
const $ = (sel) => document.querySelector(sel);
const messagesEl = $("#messages");
const emptyHint = $("#empty-hint");
const input = $("#input");
const sendBtn = $("#send-btn");
const stopBtn = $("#stop-btn");
const steerBtn = $("#steer-btn");
const queueBtn = $("#queue-btn");
const sessionListEl = $("#session-list");

let state = null;              // last /api/state payload
let isBusy = false;            // mirror of the busy flag for keyboard shortcuts
let sidebarTab = "web";        // "web" = web/TUI sessions, "telegram" = bridge sessions
let live = null;               // { msgEl, textEl, thinkingEl, toolArgs: {} } current streaming assistant message
let rafPending = false;
let pendingAttachments = [];   // [{name, path, mimeType, size, dataBase64}]

// View settings (persisted): expandThink/expandTools = thinking/tool blocks open
// by default, tail = expanded blocks follow streaming output instead of sitting at top
const viewSettings = { expandThink: false, expandTools: false, tail: false };
try {
  // one-off migration: old combined piweb-view-expand seeds both, unless the new keys exist
  const get = (k) => localStorage.getItem(k);
  const legacy = get("piweb-view-expand") === "1";
  viewSettings.expandThink = get("piweb-view-expand-think") !== null ? get("piweb-view-expand-think") === "1" : legacy;
  viewSettings.expandTools = get("piweb-view-expand-tools") !== null ? get("piweb-view-expand-tools") === "1" : legacy;
  viewSettings.tail = get("piweb-view-tail") === "1";
} catch {}

// With tail on, pin every open block's scroll container to its newest output
function applyTailScroll(root = messagesEl) {
  if (!viewSettings.tail) return;
  root.querySelectorAll("details.block").forEach((d) => {
    if (!d.open) return;
    const b = d.querySelector(".body");
    if (b) b.scrollTop = b.scrollHeight;
  });
}

marked.setOptions({ breaks: true, gfm: true });

// Per-browser client identity: the server gives each client id its own session.
// localStorage is shared across tabs of the same browser, so tabs share a
// session (like ChatGPT tabs); separate devices get separate sessions.
// randomUUID() needs a secure context (we're LAN http), so build it by hand.
function newClientId() {
  const rnd = () => Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}-${rnd()}${rnd()}`;
}
let clientId = "";
try {
  clientId = localStorage.getItem("piweb-client-id") || "";
  if (!clientId) { clientId = newClientId(); localStorage.setItem("piweb-client-id", clientId); }
} catch { clientId = newClientId(); }

// ---------- helpers ----------
async function api(path, opts) {
  opts = opts || {};
  opts.headers = Object.assign({ "X-Client-Id": clientId }, opts.headers);
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(body.error || `HTTP ${res.status}`); err.status = res.status; err.body = body; throw err; }
  return body;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// SVG icon from the index.html sprite (stroke inherits currentColor via .ic)
function svgIcon(name) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", "ic");
  s.setAttribute("aria-hidden", "true");
  const u = document.createElementNS("http://www.w3.org/2000/svg", "use");
  u.setAttribute("href", `#i-${name}`);
  s.appendChild(u);
  return s;
}

// Icon + label in one element (sprite <svg> + text)
function withIcon(parent, icon, text) {
  parent.appendChild(svgIcon(icon));
  parent.appendChild(document.createTextNode(" " + text));
}

// Per-block expand/collapse. The .body is capped at 150px with its own scroll;
// this lifts the cap so a long thinking/tool output can be read in full. The
// button is a child of <details> (NOT the <summary>) and absolutely positioned
// over the heading, so clicking it never triggers the summary's open/close
// toggle — no preventDefault dance needed.
function addBlockExpand(d) {
  if (d.querySelector(":scope > .block-expand")) return;
  const btn = el("button", "block-expand", "⤢");
  btn.title = "Expand this block to full height";
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const on = d.classList.toggle("expanded");
    btn.textContent = on ? "⤡" : "⤢";
    btn.title = on ? "Collapse back to the fixed height" : "Expand this block to full height";
  });
  d.appendChild(btn);
}

function scrollDown(force = false) {
  const chat = messagesEl.parentElement; // #chat is the scroll container
  if (!force && !atBottom) return; // don't yank the user back if they scrolled up
  chat.scrollTop = chat.scrollHeight;
}
let atBottom = true;
const chatEl = () => messagesEl.parentElement;
function updateScrollUI() {
  const chat = chatEl();
  atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
  $("#scroll-bottom").classList.toggle("hidden", atBottom);
}
function forceBottom() {
  requestAnimationFrame(() => {
    const chat = chatEl();
    chat.scrollTop = chat.scrollHeight;
    updateScrollUI();
  });
}
function scheduleRender(fn) {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; fn(); });
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Turn absolute image paths in text into inline thumbnails (ComfyUI output,
// uploads, etc.). Unknown/broken paths hide themselves via onerror.
function linkifyImagePaths(html) {
  return html.replace(
    /(^|[^\w"'=])(\/(?:mnt|home|tmp|var)\/[^\s<>"']+\.(?:png|jpe?g|webp|gif))/gi,
    (_m, pre, p) => {
      const enc = encodeURIComponent(p);
      return `${pre}<a href="/img?path=${enc}" target="_blank" rel="noopener"><img class="inline-img" src="/img?path=${enc}" loading="lazy" onerror="this.style.display='none'"></a>`;
    },
  );
}

function renderMarkdown(target, text) {
  target.innerHTML = linkifyImagePaths(marked.parse(text || ""));
  // Chat links open in a new tab — navigating away loses the chat view.
  target.querySelectorAll("a[href]").forEach((a) => {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  });
  highlightCode(target);
}

// Syntax-highlight fenced code blocks (hljs vendored from the pi SDK) and hang
// a copy button on each (absolutely positioned — no layout shift).
function highlightCode(target) {
  target.querySelectorAll("pre").forEach((pre) => {
    if (pre.querySelector(".copy-code")) return;
    const btn = el("button", "copy-code");
    btn.title = "Copy code";
    btn.appendChild(svgIcon("copy"));
    btn.onclick = async () => {
      const code = pre.querySelector("code");
      if (await copyText(code ? code.textContent : pre.textContent)) {
        btn.textContent = "";
        btn.appendChild(svgIcon("check"));
        setTimeout(() => { btn.textContent = ""; btn.appendChild(svgIcon("copy")); }, 1200);
      }
    };
    pre.appendChild(btn);
  });
  if (typeof hljs === "undefined") return;
  // Nodes already carrying .hljs are skipped, so re-renders stay cheap.
  target.querySelectorAll("pre code:not(.hljs)").forEach((c) => {
    try { hljs.highlightElement(c); } catch { /* non-fatal */ }
  });
}

// Clipboard: navigator.clipboard needs a secure context (we're LAN http),
// so fall back to the ancient-but-works execCommand path.
async function copyText(t) {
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

// ---------- transcript rendering ----------
function toolResultFor(id) {
  // find a toolResult message matching a toolCall id (for history render)
  if (!state) return null;
  for (const m of state.messages) {
    if (m.role === "toolResult" && m.toolCallId === id) return m;
  }
  return null;
}

function renderBlock(container, block) {
  if (block.type === "text") {
    const div = el("div", "markdown");
    renderMarkdown(div, block.text);
    container.appendChild(div);
  } else if (block.type === "thinking") {
    const d = el("details", "block thinking");
    if (viewSettings.expandThink) d.open = true;
    const ts = el("summary");
    withIcon(ts, "bulb", block.redacted ? "Thinking (redacted)" : "Thinking");
    d.appendChild(ts);
    addBlockExpand(d);
    d.appendChild(el("div", "body", block.thinking || ""));
    container.appendChild(d);
  } else if (block.type === "toolCall") {
    const result = toolResultFor(block.id);
    const d = el("details", "block tool" + (result?.isError ? " is-error" : ""));
    if (viewSettings.expandTools) d.open = true;
    const args = typeof block.arguments === "string" ? block.arguments : JSON.stringify(block.arguments ?? {}, null, 2);
    const ts = el("summary");
    withIcon(ts, "wrench", block.name);
    d.appendChild(ts);
    addBlockExpand(d);
    const body = el("div", "body");
    body.appendChild(el("div", "details-args", args.length > 1500 ? args.slice(0, 1500) + "…" : args));
    if (result) {
      const text = (result.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      const div = el("div"); // escaped, then image-path linkified (tool output can mention file paths)
      div.innerHTML = linkifyImagePaths(escapeHtml(result.isError ? "ERROR:\n" + text : text));
      body.appendChild(div);
    } else {
      body.appendChild(el("div", null, "(no result recorded)"));
    }
    d.appendChild(body);
    container.appendChild(d);
  }
}

// ISO timestamp → "14:32" (today) or "9 Dec 14:32" (older)
function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return new Date().toDateString() === d.toDateString()
    ? time
    : `${d.getDate()} ${d.toLocaleDateString([], { month: "short" })} ${time}`;
}

function fmtTokens(n) {
  if (n == null) return "?";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k";
  return String(n);
}

function metaLine(msg) {
  // msg: serialised assistant message {usage, durationMs} or {usage, durationMs, ttft}
  const parts = [];
  if (msg.durationMs != null) parts.push(`${(msg.durationMs / 1000).toFixed(1)}s`);
  if (msg.ttft != null) parts.push(`first token ${(msg.ttft / 1000).toFixed(1)}s`);
  if (msg.usage) {
    parts.push(`↑${fmtTokens(msg.usage.input)} ↓${fmtTokens(msg.usage.output)} tok`);
    if (msg.usage.cacheRead > 0) parts.push(`${fmtTokens(msg.usage.cacheRead)} cached`);
  }
  return parts.length ? parts.join(" · ") : null;
}

function addMessage(role, blocks, meta) {
  const wrap = el("div", `msg ${role}`);
  if (role === "user") {
    const bubble = el("div", "bubble");
    for (const b of blocks || []) {
      if (b.type === "text") bubble.appendChild(document.createTextNode(b.text || ""));
      else if (b.type === "image") {
        if (b.data) {
          const img = el("img", "user-img");
          img.src = `data:${b.mimeType};base64,${b.data}`;
          bubble.appendChild(img);
        } else {
          bubble.appendChild(document.createTextNode("[image]\n"));
        }
      }
    }
    wrap.appendChild(bubble);
    // Meta line under the bubble: send time + inline edit button (edit & resend
    // on history-rendered messages; entryId comes from the server)
    const metaEl = el("div", "msg-meta user-meta", fmtTime(meta?.ts));
    if (meta?.entryId) makeUserActions(wrap, bubble, blocks, meta.entryId).forEach((b) => metaEl.appendChild(b));
    if (metaEl.childNodes.length) wrap.appendChild(metaEl);
  } else if (role === "assistant") {
    for (const b of blocks || []) renderBlock(wrap, b);
    // Copy button lives inside the meta line so it never adds layout height
    const src = (blocks || []).filter((b) => b.type === "text").map((b) => b.text).join("\n\n");
    const metaEl = el("div", "msg-meta", metaLine(meta || {}) ?? "");
    if (src.trim()) {
      const copy = el("button", "copy-btn");
      copy.title = "Copy reply as Markdown";
      copy.appendChild(svgIcon("copy"));
      copy.onclick = async () => {
        if (await copyText(src)) {
          copy.textContent = "";
          copy.appendChild(svgIcon("check"));
          setTimeout(() => { copy.textContent = ""; copy.appendChild(svgIcon("copy")); }, 1200);
        }
      };
      metaEl.appendChild(copy);
    }
    if (metaEl.childNodes.length) wrap.appendChild(metaEl);
  } else {
    for (const b of blocks || []) renderBlock(wrap, b);
  }
  messagesEl.appendChild(wrap);
  emptyHint.classList.add("hidden");
  return wrap;
}

function makeUserActions(wrap, bubble, blocks, entryId) {
  if (viewerMode) return; // read-only view: no edit/copy/fork actions
  const edit = el("button", "edit-btn");
  edit.title = "Edit & resend (branches from here — later messages on the old branch are kept in the session file)";
  edit.setAttribute("aria-label", "Edit and resend");
  edit.appendChild(svgIcon("edit"));
  edit.onclick = () => startEdit(wrap, bubble, blocks, entryId);
  const fork = el("button", "fork-btn");
  fork.title = "Fork from here — a new session with history up to this message; the text lands in the composer";
  fork.setAttribute("aria-label", "Fork from here");
  fork.appendChild(svgIcon("fork"));
  fork.onclick = async () => {
    const text = (blocks || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
    try {
      await api("/api/sessions/fork", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId }),
      });
      // The switched broadcast re-renders the new session; put the text back in the composer
      input.value = text;
      autoresize();
      input.focus();
    } catch (e) { alert(`Fork failed: ${e.message}`); }
  };
  return [edit, fork];
}

// Inline editor for a user bubble: replace with textarea + save/cancel.
// Save posts to /api/edit-resend; the server branches the session tree and
// broadcasts the truncated transcript (with the new text) — that re-render
// replaces this editor, so no local cleanup is needed on success.
function startEdit(wrap, bubble, blocks, entryId) {
  const original = (blocks || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  const hadImages = (blocks || []).some((b) => b.type === "image");
  bubble.textContent = "";
  const ta = el("textarea", "edit-area");
  ta.value = original;
  ta.rows = Math.min(10, Math.max(2, original.split("\n").length));
  const row = el("div", "edit-row");
  const save = el("button", "edit-save", "Save & resend");
  const cancel = el("button", null, "Cancel");
  row.append(save, cancel);
  bubble.append(ta, row);
  if (hadImages) bubble.appendChild(el("div", "edit-note", "images from the original stay on the old branch"));
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  cancel.onclick = renderTranscript;
  save.onclick = async () => {
    const text = ta.value.trim();
    if (!text) { alert("Message is empty"); return; }
    save.disabled = true;
    try {
      lastPrompt = { text, images: [] }; // retry after an edit-resend failure resends the edit
      await api("/api/edit-resend", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId, text }),
      });
    } catch (e) {
      alert(`Edit failed: ${e.message}`);
      renderTranscript();
    }
  };
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save.onclick(); }
    if (e.key === "Escape") renderTranscript();
  });
}

function renderTranscript() {
  messagesEl.innerHTML = "";
  const msgs = state?.messages ?? [];
  if (!msgs.length) emptyHint.classList.remove("hidden");
  else {
    emptyHint.classList.add("hidden");
    for (const m of msgs) {
      if (m.role === "user" || m.role === "assistant") addMessage(m.role, m.content, m);
      // toolResult messages render inside their toolCall block
    }
    groupToolWall();
  }
  renderCompactionNote(); // always, so the indicator survives any re-render
  applyTailScroll(); // tail on: land expanded blocks on their newest output
}

// Compaction indicator: a horizontal rule in the transcript that reads
// "Compacting context…" while a compaction runs (manual button OR automatic
// threshold/overflow — both emit compaction_start/end on the event stream) and
// flips to "✓ Compacted · before → after tokens" on compaction_end. Kept in
// compactionNote so it survives the full re-render the new projection triggers;
// cleared when you switch to a different session.
let compactionNote = null; // null | { status: "compacting"|"compacted", before, after }
function renderCompactionNote() {
  messagesEl.querySelectorAll(".compact-note").forEach((n) => n.remove());
  if (!compactionNote) return;
  const note = el("div", "compact-note" + (compactionNote.status === "compacting" ? " compacting" : ""));
  note.appendChild(el("span", "compact-line"));
  const label = el("span", "compact-label");
  if (compactionNote.status === "compacting") {
    label.textContent = "Compacting context…";
  } else {
    label.classList.add("done");
    const { before, after } = compactionNote;
    label.textContent = before != null && after != null
      ? `✓ Compacted · ${fmtTokens(before)} → ${fmtTokens(after)} tokens`
      : "✓ Compacted";
  }
  note.appendChild(label);
  note.appendChild(el("span", "compact-line"));
  // Placement: while compacting, the transcript still shows the full old
  // history, so the note belongs at the live end. Once compacted, the SDK
  // projection puts the summary FIRST in the condensed transcript — the note
  // must sit above it (transcript top), not be appended after everything.
  if (compactionNote.status === "compacted" && messagesEl.firstChild)
    messagesEl.insertBefore(note, messagesEl.firstChild);
  else
    messagesEl.appendChild(note);
}

// Tool-call walls: runs of consecutive tool-ish assistant messages (thinking
// + bash call + stats line, no prose) render as a stack of identical-looking
// rows. Collapse each run of ≥2 into one "N tool calls" group, keeping every
// block and meta line inside. Live (streaming) messages are excluded —
// grouping only touches settled wrappers — and a run directly after an existing
// group is absorbed into it, so a wall that grows during a run stays one group.
const WALL_SEL = "details.block.thinking, details.block.tool, .msg-meta";
function groupToolWall() {
  const isWallWrap = (k) => k.classList?.contains("msg") && k.classList.contains("assistant")
    && !k.classList.contains("live")
    && !!k.querySelector(":scope > details.block.tool")
    && [...k.children].every((c) => c.matches(WALL_SEL));
  let kids = [...messagesEl.children];
  let i = 0;
  while (i < kids.length) {
    if (!isWallWrap(kids[i])) { i++; continue; }
    let j = i;
    while (j < kids.length && isWallWrap(kids[j])) j++;
    const run = kids.slice(i, j);
    const prev = kids[i - 1];
    let group = prev?.classList?.contains("tool-group") ? prev : null;
    if (!group && run.length < 2) { i = j; continue; } // a lone tool call stays bare
    if (!group) {
      group = el("details", "block tool-group");
      group.open = viewSettings.expandTools;
      group.appendChild(el("summary"));
      messagesEl.insertBefore(group, kids[i]);
    }
    for (const k of run) {
      for (const c of [...k.children]) {
        if (c.matches(WALL_SEL)) group.appendChild(c);
      }
      k.remove();
    }
    const n = group.querySelectorAll(":scope > details.block.tool").length;
    const ts = group.querySelector("summary");
    ts.textContent = "";
    withIcon(ts, "wrench", `${n} tool calls`);
    kids = [...messagesEl.children]; // indices shifted; resume after the group
    i = kids.indexOf(group) + 1;
  }
}

// ---------- sidebar ----------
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

function renderSidebar() {
  sessionListEl.innerHTML = "";
  let shown = 0;
  const all = [];
  for (const s of state?.sessions ?? []) {
    if (!!s.telegram !== (sidebarTab === "telegram")) continue; // tab filter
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
    const isLiveBridge = !!s.telegram && s.path === state?.telegram?.bridgePath;
    const item = el("div", "session-item" + (s.id === state.sessionId ? " active" : "") + (isLiveBridge ? " live-bridge" : ""));
    item.setAttribute("role", "button"); // keyboard-reachable list item
    item.tabIndex = 0;
    item.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); item.click(); }
    });
    item.appendChild(el("span", "title", s.name || s.firstMessage || "(untitled)"));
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
        if (name?.trim()) await api("/api/sessions/rename", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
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
            `${err.message} (${err.body.holder?.busy ? "running" : "connected"}).\n\nForce delete anyway? That client loses the session and its in-flight run.`)) {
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
      viewerExit(); // leaving a read-only view back into normal mode
      api("/api/sessions/open", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: s.path }),
      });
      if (innerWidth <= 700) setSidebar(true); // mobile: tuck sidebar away after picking
    };
    sessionListEl.appendChild(item);
    }
  }
  if (!shown) {
    sessionListEl.appendChild(el("div", "no-matches",
      sessionFilter ? "No matching sessions"
        : sidebarTab === "telegram" ? "No Telegram sessions yet — enable the bridge in Settings"
        : "No sessions yet"));
  }
}

// Sidebar tabs: web/TUI sessions vs Telegram bridge sessions
function setSidebarTab(t) {
  sidebarTab = t;
  $("#tab-web").classList.toggle("active", t === "web");
  $("#tab-telegram").classList.toggle("active", t === "telegram");
  renderSidebar();
}
$("#tab-web").onclick = () => setSidebarTab("web");
$("#tab-telegram").onclick = () => setSidebarTab("telegram");

function renderStats(stats) {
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
  $("#compact-btn").classList.toggle("hidden", !(cu && cu.percent >= 60 && !isBusy));
}

async function runCompact() {
  const b = $("#compact-btn");
  b.disabled = true;
  b.textContent = "compacting…";
  try {
    await api("/api/compact", { method: "POST" });
    // Server broadcasts the new state (compaction changes the projection)
  } catch (e) {
    alert(`Compaction failed: ${e.message}`);
  }
  b.disabled = false;
  b.textContent = "compact";
}
$("#compact-btn").onclick = runCompact;

async function fetchStats() {
  try {
    const st = await api("/api/stats");
    renderStats(st);
    // Refresh sidebar when the session list changed (new session appeared,
    // message counts moved, a title landed) without a full transcript re-render
    if (st.sessions && state) {
      const same = st.sessions.length === state.sessions.length && st.sessions.every((s, i) => {
        const o = state.sessions[i];
        return o && o.id === s.id && o.messageCount === s.messageCount && o.name === s.name;
      });
      if (!same) {
        state.sessions = st.sessions;
        state.sessionId = st.sessionId ?? state.sessionId;
        renderSidebar();
      }
    }
  } catch { /* non-fatal */ }
}

function setModelChip(model) {
  const chip = $("#model-chip");
  if (!model) { chip.textContent = "—"; chip.title = ""; return; }
  // Full name can be long ("Qwen35B-A3B (Strata, local)"); the chip shows the
  // bare model name and keeps the full string as the tooltip. Dropdown has both.
  const full = model.name || model.id;
  chip.textContent = full.replace(/\s*\([^)]*\)\s*$/, "").trim() || full;
  chip.title = full;
}

// ---------- export ----------
// Markdown export built client-side from the same serialised transcript the
// UI renders, so what you download matches what you see. Thinking blocks are
// internal and excluded; tool calls become one-line blockquotes with an error
// marker where the result failed.
function buildExportMarkdown() {
  const msgs = state?.messages ?? [];
  const errIds = new Set(msgs.filter((m) => m.role === "toolResult" && m.isError).map((m) => m.toolCallId));
  const L = [`# ${currentTitle()}`, "", `*Exported from Pi Web · ${new Date().toLocaleString()}*`, ""];
  for (const m of msgs) {
    if (m.role === "user") {
      L.push(`**You**${m.ts ? " · " + new Date(m.ts).toLocaleString() : ""}`, "");
      for (const c of m.content || []) {
        if (c.type === "text" && c.text?.trim()) L.push(c.text.trim(), "");
        else if (c.type === "image") L.push("*(image)*", "");
      }
    } else if (m.role === "assistant") {
      let header = false;
      const head = () => { if (!header) { L.push("**Pi**", ""); header = true; } };
      for (const c of m.content || []) {
        if (c.type === "text" && c.text?.trim()) {
          head();
          L.push(c.text.trim(), "");
        } else if (c.type === "toolCall") {
          const args = typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments ?? {});
          const first = (args.split("\n")[0] || "").replace(/\|/g, "\\|").slice(0, 160);
          head();
          L.push(`> 🔧 **${c.name}**${errIds.has(c.id) ? " ⚠" : ""}${first ? " — " + first : ""}`, "");
        }
      }
    }
    // toolResult messages are represented by the ⚠ marker on their toolCall
  }
  return L.join("\n").replace(/\n{3,}/g, "\n\n");
}

$("#export-btn").onclick = () => {
  if (!(state?.messages ?? []).length) { alert("Nothing to export yet"); return; }
  const md = buildExportMarkdown();
  const slug = currentTitle().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "session";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
  a.download = `${slug}-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

function setThinkingChip(level) {
  const chip = $("#thinking-chip");
  chip.classList.toggle("hidden", !level);
  chip.textContent = level || "—";
}

// Topbar title: the saved session name, else the same derivation the sidebar
// uses (name → first message), else the app name.
function currentTitle() {
  if (state?.sessionName) return state.sessionName;
  const s = (state?.sessions ?? []).find((x) => x.id === state?.sessionId);
  return s?.name || s?.firstMessage || "Pi Web";
}

function applyState(next) {
  if (viewerMode) return; // a read-only view is on screen; don't clobber it
  state = next;
  renderSidebar();
  renderTranscript();
  setModelChip(state.model);
  setThinkingChip(state.thinkingLevel);
  $("#session-title").textContent = currentTitle();
  $("#ws-path").textContent = state.workspace;
  setBusy(state.busy);
  forceBottom(); // land at the newest message, not the top
  fetchStats();
}

// Working status verb (Claude Code style): a whimsical gerund above the
// composer while a run is busy, rotating every few seconds, never twice in a row.
const BUSY_VERBS = ["Honking", "Deliberating", "Discombobulating", "Puzzling",
  "Pondering", "Reticulating", "Marinating", "Percolating", "Wrangling",
  "Contemplating", "Schlepping", "Brewing"];
let busyVerbTimer = null;
let busyTickTimer = null;
let lastBusyVerb = -1;

// Elapsed run time next to the verb; runStart is null when we reconnected
// mid-run, in which case we simply show nothing rather than a wrong number.
function updateBusyElapsed() {
  const e = $("#busy-elapsed");
  e.textContent = runStart != null ? `· ${Math.round((performance.now() - runStart) / 1000)}s` : "";
}

function rotateBusyVerb() {
  let i;
  do { i = Math.floor(Math.random() * BUSY_VERBS.length); } while (i === lastBusyVerb);
  lastBusyVerb = i;
  const v = $("#busy-verb");
  v.textContent = BUSY_VERBS[i];
  v.classList.remove("verb-in"); void v.offsetWidth; v.classList.add("verb-in");
}

function setBusyStatus(b) {
  const st = $("#busy-status");
  clearInterval(busyVerbTimer); busyVerbTimer = null;
  clearInterval(busyTickTimer); busyTickTimer = null;
  st.classList.toggle("hidden", !b);
  if (b) refreshBusyVerb();
  else $("#busy-elapsed").textContent = "";
}

// Whimsy verb + elapsed tick, except while a steer is pending: then the line
// says "Steering" plainly — that's the informative state, whimsy resumes after.
function refreshBusyVerb() {
  if (!isBusy) return;
  clearInterval(busyVerbTimer); busyVerbTimer = null;
  clearInterval(busyTickTimer); busyTickTimer = null;
  if (queuedPrompts.some((q) => q.mode === "steer")) {
    $("#busy-verb").textContent = "Steering";
    $("#busy-elapsed").textContent = "";
    return;
  }
  rotateBusyVerb();
  busyVerbTimer = setInterval(rotateBusyVerb, 2800);
  updateBusyElapsed();
  busyTickTimer = setInterval(updateBusyElapsed, 1000);
}

function setBusy(b) {
  isBusy = b;
  $("#busy-dot").classList.toggle("hidden", !b);
  setBusyStatus(b);
  updateSendArea();
}

// Send-area buttons. Idle: just Send. Busy: Stop always, plus Steer/Queue once
// there's something to send (typed text or an attachment). Enter steers.
function updateSendArea() {
  const hasContent = !!(input.value.trim() || pendingAttachments.length);
  sendBtn.classList.toggle("hidden", isBusy);
  stopBtn.classList.toggle("hidden", !isBusy);
  steerBtn.classList.toggle("hidden", !isBusy || !hasContent);
  queueBtn.classList.toggle("hidden", !isBusy || !hasContent);
}

// After a run, optimistic user bubbles (added client-side at send time) lack
// the server-assigned entryId that edit-and-resend needs. Pull /api/state and
// add the edit button to any user meta line missing one. No-op if counts drift.
async function syncUserEntryIds() {
  try {
    const st = await api("/api/state");
    const users = st.messages.filter((m) => m.role === "user");
    const wraps = [...messagesEl.querySelectorAll(".msg.user")];
    if (wraps.length !== users.length) return;
    wraps.forEach((w, i) => {
      const metaEl = w.querySelector(".msg-meta");
      if (!metaEl || metaEl.querySelector(".edit-btn") || !users[i].entryId) return;
      makeUserActions(w, w.querySelector(".bubble"), users[i].content, users[i].entryId)
        .forEach((b) => metaEl.appendChild(b));
    });
  } catch { /* non-fatal */ }
}

// ---------- live streaming ----------
let runStart = null;      // performance.now() at agent_start, for TTFT
let lastTTFT = null;      // measured time-to-first-token of the current run

function startLiveAssistant() {
  live = {
    msgEl: el("div", "msg assistant live"),
    textEl: null,
    thinkingEl: null,
    toolEls: {},
  };
  messagesEl.appendChild(live.msgEl);
  emptyHint.classList.add("hidden");
  scrollDown();
}

function ensureTextEl(contentIndex) {
  if (!live.textEl) {
    live.textEl = el("div", "markdown");
    live.msgEl.appendChild(live.textEl);
  }
  return live.textEl;
}

function handleEvent(ev) {
  if (viewerMode) return; // live events belong to the real session, not the viewer
  if (!ev || !ev.type) return;
  switch (ev.type) {
    case "agent_start":
      setBusy(true);
      runStart = performance.now();
      lastTTFT = null;
      break;
    case "agent_settled": {
      const dur = runStart != null ? performance.now() - runStart : 0;
      setBusy(false);
      live = null;
      runStart = null;
      // The SDK delivers queued follow-ups INSIDE one start→settled window
      // (verified via event probe 2026-12-09: one agent_start covers q1+q2),
      // and settled means "no queued continuations" — so the mirror is empty now
      queuedPrompts = [];
      renderQueue();
      fetchStats(); // context usage + compaction count change after a run
      syncUserEntryIds(); // give the just-sent user bubble its edit button
      if (notifyEnabled && dur > 3000) runFinishedNotify();
      break;
    }
    case "message_start":
      if (ev.message?.role === "assistant") startLiveAssistant();
      break;
    case "message_update": {
      const ae = ev.assistantMessageEvent;
      if (!ae) break;
      if (!live) startLiveAssistant();
      if (ae.type === "text_delta") {
        if (runStart != null && lastTTFT == null) lastTTFT = performance.now() - runStart;
        const t = ensureTextEl();
        t.dataset.buf = (t.dataset.buf || "") + ae.delta;
        scheduleRender(() => renderMarkdown(t, t.dataset.buf));
        scrollDown();
      } else if (ae.type === "thinking_delta") {
        if (!live.thinkingEl) {
          live.thinkingEl = el("details", "block thinking");
          if (viewSettings.expandThink) live.thinkingEl.open = true;
          const ts = el("summary");
          withIcon(ts, "bulb", "Thinking");
          live.thinkingEl.appendChild(ts);
          addBlockExpand(live.thinkingEl);
          live.thinkingEl.appendChild(el("div", "body"));
          live.msgEl.prepend(live.thinkingEl);
        }
        live.thinkingEl.querySelector(".body").textContent += ae.delta;
        if (viewSettings.tail && live.thinkingEl.open) {
          const b = live.thinkingEl.querySelector(".body");
          b.scrollTop = b.scrollHeight;
        }
        scrollDown();
      }
      break;
    }
    case "message_end":
      // Authoritative render replaces any live approximation
      if (ev.message?.role === "assistant" && live) {
        const meta = { usage: ev.message.usage, durationMs: ev.message.durationMs ?? null };
        if (lastTTFT != null) { meta.ttft = lastTTFT; lastTTFT = null; } // TTFT belongs to the run's first reply
        const wrap = addMessage("assistant", ev.message.content, meta);
        live.msgEl.replaceWith(wrap);
        groupToolWall();
        applyTailScroll();
        live = null;
      }
      break;
    case "tool_execution_start": {
      if (!live) startLiveAssistant();
      const d = el("details", "block tool");
      if (viewSettings.expandTools) d.open = true;
      const ts = el("summary");
      withIcon(ts, "wrench", ev.toolName);
      d.appendChild(ts);
      addBlockExpand(d);
      const body = el("div", "body");
      const args = typeof ev.args === "string" ? ev.args : JSON.stringify(ev.args ?? {}, null, 2);
      body.appendChild(el("div", "details-args running", args.length > 1500 ? args.slice(0, 1500) + "…" : args));
      body.appendChild(el("div", "result running", "running"));
      d.appendChild(body);
      live.msgEl.appendChild(d);
      live.toolEls[ev.toolCallId] = body;
      scrollDown();
      break;
    }
    case "tool_execution_update": {
      const body = live?.toolEls?.[ev.toolCallId];
      if (!body) break;
      const r = body.querySelector(".result");
      if (r && ev.partialResult !== undefined) {
        const text = typeof ev.partialResult === "string" ? ev.partialResult
          : (ev.partialResult?.output ?? JSON.stringify(ev.partialResult));
        r.textContent = String(text).slice(-2000);
        if (viewSettings.tail && d0Open(body)) body.scrollTop = body.scrollHeight;
        scrollDown();
      }
      break;
    }
    case "tool_execution_end": {
      const body = live?.toolEls?.[ev.toolCallId];
      if (!body) break;
      body.querySelectorAll(".running").forEach((n) => n.classList.remove("running"));
      const r = body.querySelector(".result");
      if (r) {
        const text = typeof ev.result === "string" ? ev.result
          : (ev.result?.output ?? JSON.stringify(ev.result, null, 2) ?? "");
        r.textContent = (ev.isError ? "ERROR: " : "") + String(text).slice(0, 4000);
        if (ev.isError) body.closest("details").classList.add("is-error");
        if (viewSettings.tail && d0Open(body)) body.scrollTop = body.scrollHeight;
      }
      scrollDown();
      break;
    }
    case "queue_update":
      // Authoritative queue state from the SDK (fired on enqueue AND delivery):
      // replaces the optimistic mirror wholesale. Steering messages are pending
      // injection at the next turn boundary; followUps wait for the run to end.
      queuedPrompts = [
        ...(ev.steering ?? []).map((t) => ({ text: t, mode: "steer" })),
        ...(ev.followUp ?? []).map((t) => ({ text: t, mode: "queue" })),
      ];
      renderQueue();
      break;
    case "compaction_start":
      compactionNote = { status: "compacting" };
      renderCompactionNote();
      scrollDown();
      break;
    case "compaction_end":
      if (ev.aborted) { compactionNote = null; renderCompactionNote(); }
      else {
        const r = ev.result ?? {};
        compactionNote = { status: "compacted", before: r.tokensBefore ?? null, after: r.estimatedTokensAfter ?? null };
        renderCompactionNote();
        fetchStats(); // context usage dropped — refresh the bar
      }
      break;
    case "error":
      addErrorWithRetry(ev.message || "error");
      break;
  }
}

// ---------- SSE ----------
function connectSSE() {
  const es = new EventSource(`/api/events?cid=${encodeURIComponent(clientId)}`);
  let opened = false;
  es.onopen = () => {
    if (!opened) { opened = true; return; }
    // Reconnected after a drop or server restart: resync so the tab isn't stale
    api("/api/state").then(applyState).catch(() => {});
  };
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "event") handleEvent(msg.event);
    else if (msg.type === "switched") {
      if (msg.state?.sessionId !== state?.sessionId) compactionNote = null; // real session switch
      live = null;
      queuedPrompts = []; // the new session's queue is unknown; drop the local mirror
      renderQueue();
      applyState(msg.state);
      // Edit & resend: server branches the tree, then carries the new user text
      if (msg.branchUser) {
        addMessage("user", [{ type: "text", text: msg.branchUser }], { ts: new Date().toISOString() });
        scrollDown(true);
      }
    }
    else if (msg.type === "error") handleEvent({ type: "error", message: msg.message });
  };
  es.onerror = () => { /* EventSource auto-reconnects (retry: 2000) */ };
}

// ---------- composer ----------
function autoresize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 200) + "px";
}
input.addEventListener("input", () => { autoresize(); updateSendArea(); });

// Touch keyboards have no Shift key: Enter always makes a newline there and
// sending happens via the send button. Require BOTH coarse-pointer and no-hover
// so touch-enabled laptops / headless browsers (pointer:fine, hover:none) keep
// Enter-to-send; only true phones/tablets match both.
const COARSE = matchMedia("(hover: none)").matches && matchMedia("(pointer: coarse)").matches;
if (COARSE) {
  const note = $("#composer-note");
  note.textContent = "";
  note.appendChild(document.createTextNode("Send with the send button · "));
  note.appendChild(el("code", null, "@"));
  note.appendChild(document.createTextNode(" prioritises a source · "));
  note.appendChild(el("code", null, "/"));
  note.appendChild(document.createTextNode(" for commands"));
}

// Prompt history recall: ↑/↓ on an empty composer walks recent sends.
const PROMPT_HISTORY_KEY = "piweb-prompt-history";
let promptHistory = [];
try { promptHistory = JSON.parse(localStorage.getItem(PROMPT_HISTORY_KEY) || "[]"); } catch {}
let histIdx = -1;
function pushPromptHistory(text) {
  if (!text || promptHistory[promptHistory.length - 1] === text) return;
  promptHistory.push(text);
  if (promptHistory.length > 30) promptHistory = promptHistory.slice(-30);
  try { localStorage.setItem(PROMPT_HISTORY_KEY, JSON.stringify(promptHistory)); } catch {}
}

input.addEventListener("keydown", (e) => {
  const menuOpen = !hintMenu.classList.contains("hidden");
  if (menuOpen) {
    const n = slashMatches.length || hintMatches.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      hintIdx = (hintIdx + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      if (slashMatches.length) renderSlashItems(); else renderHintItems();
      return;
    }
    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); pickHint(); return; }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); hideHintMenu(); return; }
  }
  if (e.key === "Enter" && !e.shiftKey && !COARSE) { e.preventDefault(); send(); return; }
  if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !input.value && promptHistory.length) {
    e.preventDefault();
    if (e.key === "ArrowUp") histIdx = histIdx <= 0 ? 0 : histIdx - 1;
    else histIdx = histIdx <= 0 ? -1 : histIdx + 1;
    input.value = histIdx === -1 ? "" : promptHistory[histIdx];
    autoresize();
  }
});

// Last prompt sent, for the retry-on-error button. Images are kept in memory
// only (not persisted) — retry after a page reload just won't offer.
let lastPrompt = null;

// Shared by send() and the retry button. Caveat: if the failed run already
// recorded the user message server-side, a retry can leave a duplicate in the
// transcript; the next full state render reflects whatever really landed.
async function doPrompt(text, images, mode = "steer") {
  lastPrompt = { text, images: images.map((a) => ({ mimeType: a.mimeType, dataBase64: a.dataBase64 })) };
  // Queue mirroring uses the LOCAL busy flag, not the server's response flag:
  // the response can arrive after the queued run's agent_start via SSE (fast
  // local models finish in ~2s), and a chip pushed after its own pop never
  // drains. The mirror is synced on the same SSE stream, so ordering holds —
  // hence the chip is pushed synchronously, BEFORE the await.
  const willQueue = isBusy;
  if (willQueue) { queuedPrompts.push({ text, mode }); renderQueue(); }
  try {
    await api("/api/prompt", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, images, mode }),
    });
  } catch (e) {
    if (willQueue) { queuedPrompts.shift(); renderQueue(); } // never queued; drop the chip
    addErrorWithRetry(e.message);
  }
}

async function send(mode = "steer") {
  hideHintMenu();
  const text = input.value.trim();
  if (!text && !pendingAttachments.length) return;
  // Slash commands run locally instead of being sent to the model; unknown
  // "/..." text falls through and sends as an ordinary message.
  if (text.startsWith("/") && !pendingAttachments.length) {
    const [cmd, ...rest] = text.split(/\s+/);
    if (COMMANDS.some((c) => c.cmd === cmd.toLowerCase())) {
      input.value = "";
      autoresize();
      updateSendArea();
      runCommand(cmd.toLowerCase(), rest.join(" "));
      return;
    }
  }
  pushPromptHistory(text);
  histIdx = -1;
  let full = text;
  if (pendingAttachments.length) {
    const lines = pendingAttachments.map((a) => `- ${a.path}`).join("\n");
    full += (full ? "\n\n" : "") + `Attached files (read them with your tools):\n${lines}`;
  }
  const images = pendingAttachments.filter((a) => a.mimeType?.startsWith("image/"));
  const userBlocks = [{ type: "text", text: full }];
  for (const a of images) userBlocks.push({ type: "image", mimeType: a.mimeType, data: a.dataBase64 });
  input.value = "";
  autoresize();
  addMessage("user", userBlocks, { ts: new Date().toISOString() });
  scrollDown(true);
  pendingAttachments = [];
  renderAttachments();
  updateSendArea();
  await doPrompt(full, images, mode);
}

// Error bubbles get a retry button when there's a prompt to resend
function addErrorWithRetry(msg) {
  const wrap = addMessage("error", [{ type: "text", text: msg }]);
  if (lastPrompt) {
    const retry = el("button", "retry-btn", "↻ retry");
    retry.title = "Resend the last prompt";
    retry.onclick = () => { wrap.remove(); doPrompt(lastPrompt.text, lastPrompt.images); };
    wrap.appendChild(retry);
  }
  return wrap;
}

// Queued follow-ups: messages sent while a run is in flight sit in the SDK's
// follow-up queue, invisible until delivered. This is a client-side mirror —
// the server says "busy" at accept time, and each agent_start pops one.
let queuedPrompts = []; // [{ text, mode: "steer" | "queue" }]; mirror of the SDK queues
function renderQueue() {
  const wrap = $("#queue-wrap");
  wrap.innerHTML = "";
  wrap.classList.toggle("hidden", !queuedPrompts.length);
  for (const q of queuedPrompts) {
    const chip = el("span", "chip queued");
    chip.title = q.mode === "steer" ? "Steering — joins the current run at the next turn boundary" : "Queued — delivered when the run finishes";
    withIcon(chip, q.mode === "steer" ? "steer" : "queue", q.text.length > 60 ? q.text.slice(0, 60) + "…" : q.text);
    wrap.appendChild(chip);
  }
  refreshBusyVerb();
}

sendBtn.onclick = () => send();
steerBtn.onclick = () => send("steer");
queueBtn.onclick = () => send("queue");
stopBtn.onclick = () => api("/api/stop", { method: "POST" });

// ---------- slash commands ----------
// Everything here runs against existing endpoints — no new server surface.
const COMMANDS = [
  { cmd: "/new", desc: "Start a new session" },
  { cmd: "/compact", desc: "Summarise older context now" },
  { cmd: "/model", desc: "Switch model — /model <name>, or bare to open the picker" },
  { cmd: "/thinking", desc: "Set thinking level — /thinking off|minimal|low|medium|high|xhigh|max" },
  { cmd: "/help", desc: "List these commands" },
];

// Transient in-chat notice (slash-command feedback, /help). Cleared on the
// next transcript re-render, like everything else in #messages.
function showNotice(text) {
  messagesEl.querySelectorAll(".notice").forEach((n) => n.remove());
  const n = el("div", "notice", text);
  messagesEl.appendChild(n);
  scrollDown();
}

function runCommand(cmd, arg) {
  switch (cmd) {
    case "/new":
      viewerExit();
      api("/api/sessions/new", { method: "POST" }).catch((e) => alert(`New session failed: ${e.message}`));
      break;
    case "/compact":
      if (isBusy) { showNotice("Pi is busy — /compact waits for the run to finish"); break; }
      runCompact();
      break;
    case "/model":
      if (arg) setModelByName(arg); else $("#model-chip").click();
      break;
    case "/thinking":
      if (arg) setThinkingByName(arg); else $("#thinking-chip").click();
      break;
    case "/help":
      showNotice(COMMANDS.map((c) => `${c.cmd} — ${c.desc}`).join("\n"));
      break;
  }
}

async function setModelByName(q) {
  try {
    const data = await api("/api/models");
    const needle = q.toLowerCase();
    const m = data.models.find((x) => x.id.toLowerCase() === needle)
      || data.models.find((x) => x.name.toLowerCase().includes(needle) || x.id.toLowerCase().includes(needle));
    if (!m) {
      showNotice(`No model matching "${q}". Available:\n` + data.models.map((x) => `${x.provider}/${x.id}`).join("\n"));
      return;
    }
    const r = await api("/api/model", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: m.provider, id: m.id }),
    });
    if (state) state.model = r.model;
    setModelChip(r.model);
    showNotice(`Model set to ${r.model?.name || m.name || q}`);
  } catch (e) { showNotice(`Model switch failed: ${e.message}`); }
}

function setThinkingByName(q) {
  const lvl = THINKING_LEVELS.find((l) => l === q.toLowerCase());
  if (!lvl) { showNotice(`Unknown thinking level "${q}". Levels: ${THINKING_LEVELS.join(", ")}`); return; }
  api("/api/thinking", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ level: lvl }),
  }).then((r) => {
    if (state) state.thinkingLevel = r.level;
    setThinkingChip(r.level);
    showNotice(`Thinking level: ${r.level}`);
  }).catch((e) => showNotice(`Thinking change failed: ${e.message}`));
}

$("#new-chat").onclick = () => { viewerExit(); api("/api/sessions/new", { method: "POST" }); };
function setSidebar(hidden) {
  document.body.classList.toggle("sidebar-hidden", hidden);
  try { localStorage.setItem("piweb-sidebar-hidden", hidden ? "1" : "0"); } catch {}
}
$("#sidebar-toggle").onclick = () => setSidebar(!document.body.classList.contains("sidebar-hidden"));
$("#sidebar-close").onclick = () => setSidebar(true);
$("#scroll-bottom").onclick = () => forceBottom();
chatEl().addEventListener("scroll", updateScrollUI);

// Sidebar default: hidden on mobile (expand via hamburger), visible on desktop.
// An explicit user choice (localStorage) wins over the default.
try {
  const saved = localStorage.getItem("piweb-sidebar-hidden");
  if (saved !== null) document.body.classList.toggle("sidebar-hidden", saved === "1");
  else if (innerWidth <= 700) document.body.classList.add("sidebar-hidden");
} catch {
  if (innerWidth <= 700) document.body.classList.add("sidebar-hidden");
}

// ---------- attachments ----------
function renderAttachments() {
  const wrap = $("#attachments");
  wrap.innerHTML = "";
  wrap.classList.toggle("hidden", !pendingAttachments.length);
  pendingAttachments.forEach((a, i) => {
    const chip = el("span", "chip");
    withIcon(chip, "file", `${a.name} (${Math.round(a.size / 1024)}KB)`);
    const x = el("button", null, "×");
    x.onclick = () => { pendingAttachments.splice(i, 1); renderAttachments(); };
    chip.appendChild(x);
    wrap.appendChild(chip);
  });
  updateSendArea();
}

$("#attach-btn").onclick = () => $("#file-input").click();

// Shared by the paperclip, clipboard paste, and drag & drop
async function handleFiles(fileList) {
  for (const file of fileList) {
    if (file.size > 50 * 1024 * 1024) { alert(`${file.name} is over 50MB`); continue; }
    const dataBase64 = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result.split(",")[1]);
      r.onerror = rej;
      r.readAsDataURL(file);
    });
    try {
      const up = await api("/api/upload", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: file.name, mimeType: file.type, dataBase64 }),
      });
      pendingAttachments.push({ name: file.name, path: up.path, mimeType: up.mimeType, size: up.size, dataBase64 });
    } catch (err) { alert(`Upload failed: ${err.message}`); }
  }
  renderAttachments();
}

$("#file-input").onchange = (e) => {
  handleFiles([...e.target.files]);
  e.target.value = "";
};

// Paste (e.g. a screenshot) goes straight into the composer
document.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  handleFiles(files);
});

// Drag & drop anywhere on the page
for (const evt of ["dragenter", "dragover"]) {
  window.addEventListener(evt, (e) => { e.preventDefault(); document.body.classList.add("dragover"); });
}
window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget) return; // still inside the window
  document.body.classList.remove("dragover");
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("dragover");
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) handleFiles(files);
});

// ---------- image lightbox ----------
$("#lightbox").onclick = () => $("#lightbox").classList.add("hidden");
messagesEl.addEventListener("click", (e) => {
  const img = e.target.closest("img.inline-img, img.user-img");
  if (!img) return;
  e.preventDefault(); // the inline ones sit inside <a target="_blank"> links
  $("#lightbox img").src = img.src;
  $("#lightbox").classList.remove("hidden");
});

// ---------- global keyboard shortcuts ----------
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (viewerMode) { viewerExit(); return; }
    if (!$("#metrics-overlay").classList.contains("hidden")) { closeMetrics(); return; }
    if (!$("#settings-overlay").classList.contains("hidden")) { closeSettings(); return; }
    if (!$("#model-menu").classList.contains("hidden")) { $("#model-menu").classList.add("hidden"); return; }
    if (!$("#thinking-menu").classList.contains("hidden")) { $("#thinking-menu").classList.add("hidden"); return; }
    if (!$("#lightbox").classList.contains("hidden")) { $("#lightbox").classList.add("hidden"); return; }
    if (document.querySelector("textarea.edit-area")) return; // the inline editor's own Esc cancels
    if (isBusy) api("/api/stop", { method: "POST" }).catch(() => {});
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    const s = $("#session-search");
    s.focus();
    s.select();
  }
});

// ---------- model dropdown ----------
$("#model-chip").onclick = async () => {
  const menu = $("#model-menu");
  if (!menu.classList.contains("hidden")) { menu.classList.add("hidden"); return; }
  let data;
  try { data = await api("/api/models"); } catch (e) { alert(`Could not load models: ${e.message}`); return; }
  menu.innerHTML = "";
  for (const m of data.models) {
    const isCurrent = data.current && data.current.id === m.id && data.current.provider === m.provider;
    const item = el("div", "model-item" + (isCurrent ? " current" : ""));
    item.appendChild(el("span", "m-name", (isCurrent ? "✓ " : "") + m.name));
    item.appendChild(el("span", "m-prov", m.provider));
    item.onclick = async () => {
      menu.classList.add("hidden");
      try {
        const r = await api("/api/model", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: m.provider, id: m.id }),
        });
        if (state) state.model = r.model;
        setModelChip(r.model);
      } catch (e) { alert(`Model switch failed: ${e.message}`); }
    };
    menu.appendChild(item);
  }
  if (!data.models.length) menu.appendChild(el("div", "no-matches", "No models available"));
  menu.classList.remove("hidden");
};
document.addEventListener("click", (e) => {
  if (!e.target.closest("#model-menu") && !e.target.closest("#model-chip")) $("#model-menu").classList.add("hidden");
  if (!e.target.closest("#thinking-menu") && !e.target.closest("#thinking-chip")) $("#thinking-menu").classList.add("hidden");
  if (!e.target.closest("#hint-menu")) hideHintMenu();
});

// ---------- @hint autocomplete ----------
// @docs/@web/@ha are aliases for MCP servers; any server in mcp.json also works
// under its raw name. Resolution lives server-side (the hint extension in
// server.mjs injects the source-priority steer via before_agent_start); this
// is just the picker.
let hintTokens = [];
api("/api/hints").then((r) => { hintTokens = r.tokens; }).catch(() => {});
const hintMenu = $("#hint-menu");
let hintIdx = 0;
let hintMatches = [];
let slashMatches = [];   // slash-command picker shares the hint menu

function hintPartialAtCaret() {
  const before = input.value.slice(0, input.selectionStart ?? input.value.length);
  const m = before.match(/(^|\s)@([A-Za-z0-9_-]*)$/);
  return m ? m[2].toLowerCase() : null; // null = no token being typed
}
function renderHintItems() {
  hintMenu.innerHTML = "";
  hintMatches.forEach((t, i) => {
    const item = el("div", "hint-item" + (i === hintIdx ? " active" : ""));
    item.appendChild(el("span", "hint-token" + (t.raw ? " raw" : ""), "@" + t.token));
    item.appendChild(el("span", "hint-desc", t.desc));
    // mousedown (not click) so the textarea keeps focus
    item.onmousedown = (ev) => { ev.preventDefault(); hintIdx = i; pickHint(); };
    hintMenu.appendChild(item);
  });
}
function renderSlashItems() {
  hintMenu.innerHTML = "";
  slashMatches.forEach((c, i) => {
    const item = el("div", "hint-item" + (i === hintIdx ? " active" : ""));
    item.appendChild(el("span", "hint-token", c.cmd));
    item.appendChild(el("span", "hint-desc", c.desc));
    item.onmousedown = (ev) => { ev.preventDefault(); hintIdx = i; pickHint(); };
    hintMenu.appendChild(item);
  });
}
function updateHintMenu() {
  // The slash-command picker takes priority while the whole value is "/word"
  const sp = /^\/[A-Za-z]*$/.test(input.value) ? input.value.slice(1).toLowerCase() : null;
  if (sp !== null) {
    slashMatches = COMMANDS.filter((c) => c.cmd.slice(1).startsWith(sp));
    if (slashMatches.length) {
      hintIdx = Math.min(hintIdx, slashMatches.length - 1);
      renderSlashItems();
      hintMenu.classList.remove("hidden");
      return;
    }
    hideHintMenu();
    return;
  }
  const partial = hintPartialAtCaret();
  if (partial === null || !hintTokens.length) { hideHintMenu(); return; }
  hintMatches = hintTokens.filter((t) => t.token.startsWith(partial));
  if (!hintMatches.length) { hideHintMenu(); return; }
  hintIdx = Math.min(hintIdx, hintMatches.length - 1);
  renderHintItems();
  hintMenu.classList.remove("hidden");
}
function hideHintMenu() { hintMenu.classList.add("hidden"); hintMatches = []; slashMatches = []; hintIdx = 0; }
function pickHint() {
  if (slashMatches.length) {
    const c = slashMatches[hintIdx];
    if (!c) { hideHintMenu(); return; }
    input.value = c.cmd + " ";
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    hideHintMenu();
    autoresize();
    return;
  }
  const t = hintMatches[hintIdx];
  if (!t) { hideHintMenu(); return; }
  const pos = input.selectionStart ?? input.value.length;
  const stripped = input.value.slice(0, pos).replace(/@[A-Za-z0-9_-]*$/, "");
  input.value = stripped + "@" + t.token + " " + input.value.slice(pos);
  const caret = stripped.length + t.token.length + 2;
  input.focus();
  input.setSelectionRange(caret, caret);
  hideHintMenu();
  autoresize();
}
input.addEventListener("input", () => { hintIdx = 0; updateHintMenu(); });

// ---------- thinking level dropdown ----------
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
$("#thinking-chip").onclick = async () => {
  const menuEl = $("#thinking-menu");
  if (!menuEl.classList.contains("hidden")) { menuEl.classList.add("hidden"); return; }
  let data;
  try { data = await api("/api/models"); } catch (e) { alert(`Could not load models: ${e.message}`); return; }
  menuEl.innerHTML = "";
  for (const lvl of THINKING_LEVELS) {
    const isCurrent = data.thinkingLevel === lvl;
    const item = el("div", "model-item" + (isCurrent ? " current" : ""));
    item.appendChild(el("span", "m-name", (isCurrent ? "✓ " : "") + lvl));
    item.onclick = async () => {
      menuEl.classList.add("hidden");
      try {
        const r = await api("/api/thinking", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ level: lvl }),
        });
        if (state) state.thinkingLevel = r.level;
        setThinkingChip(r.level);
      } catch (e) { alert(`Thinking level change failed: ${e.message}`); }
    };
    menuEl.appendChild(item);
  }
  menuEl.classList.remove("hidden");
};

// ---------- run-finished notification ----------
// Real Notifications need a secure context — absent on LAN http — so the
// fallback (title flash + short beep, only while the tab is hidden) carries
// the load here; the Notification path kicks in if ever served via https/localhost.
let notifyEnabled = false;
try { notifyEnabled = localStorage.getItem("piweb-notify") === "1"; } catch {}

function refreshNotifyBtn() {
  const b = $("#notify-btn");
  b.textContent = "";
  b.appendChild(svgIcon(notifyEnabled ? "bell" : "bell-off"));
  b.title = notifyEnabled ? "Run-finished notifications on" : "Notify me when a run finishes";
  b.setAttribute("aria-pressed", notifyEnabled ? "true" : "false");
}
$("#notify-btn").onclick = async () => {
  notifyEnabled = !notifyEnabled;
  try { localStorage.setItem("piweb-notify", notifyEnabled ? "1" : "0"); } catch {}
  if (notifyEnabled && "Notification" in window && Notification.permission === "default") {
    try { await Notification.requestPermission(); } catch { /* non-fatal */ }
  }
  refreshNotifyBtn();
};
refreshNotifyBtn();

function runFinishedNotify() {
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

// With tail on, pin every open block's scroll container to its newest output
// (see applyTailScroll above); d0Open = the block's details element is open
function d0Open(body) {
  const d = body.closest("details");
  return !!d && d.open;
}

// ---------- view toggles (sidebar footer) ----------
function refreshViewToggles() {
  for (const [id, on] of [
    ["#toggle-expand-think", viewSettings.expandThink],
    ["#toggle-expand-tool", viewSettings.expandTools],
    ["#toggle-tail", viewSettings.tail],
  ]) {
    $(id).classList.toggle("active", on);
    $(id).setAttribute("aria-pressed", on ? "true" : "false");
  }
}
function bindExpandToggle(btnId, key, blockSel, lsKey) {
  $(btnId).onclick = () => {
    viewSettings[key] = !viewSettings[key];
    try { localStorage.setItem(lsKey, viewSettings[key] ? "1" : "0"); } catch {}
    // Apply to blocks already on screen: open/close them, predictable either way
    messagesEl.querySelectorAll(blockSel).forEach((d) => { d.open = viewSettings[key]; });
    if (viewSettings[key]) applyTailScroll();
    refreshViewToggles();
  };
}
bindExpandToggle("#toggle-expand-think", "expandThink", "details.block.thinking", "piweb-view-expand-think");
bindExpandToggle("#toggle-expand-tool", "expandTools", "details.block.tool, details.tool-group", "piweb-view-expand-tools");
$("#toggle-tail").onclick = () => {
  viewSettings.tail = !viewSettings.tail;
  try { localStorage.setItem("piweb-view-tail", viewSettings.tail ? "1" : "0"); } catch {}
  if (viewSettings.tail) applyTailScroll();
  refreshViewToggles();
};
refreshViewToggles();
updateSendArea();

// ---------- read-only viewer (live bridge session, or any session file) ----------
// The server serves /api/sessions/view as a pure disk read (parse + project,
// no session object) — so watching the live Telegram session (or anything else)
// can't contaminate it: there is no second writer, by construction. Polls while
// open so the transcript follows the bridge as it works.
let viewerMode = null; // { path, timer }

function viewerExit() {
  if (!viewerMode) return;
  clearInterval(viewerMode.timer);
  viewerMode = null;
  document.body.classList.remove("viewer-mode");
  document.querySelector("#viewer-banner")?.remove();
  api("/api/state").then((st) => { if (!viewerMode) applyState(st); }).catch(() => {});
}

async function openViewer(s) {
  viewerExit();
  viewerMode = { path: s.path, timer: null };
  document.body.classList.add("viewer-mode");
  const main = document.querySelector("#main");
  const banner = el("div", null); banner.id = "viewer-banner";
  const vt = el("span", "viewer-title");
  vt.appendChild(svgIcon("eye"));
  vt.appendChild(document.createTextNode(` Read-only — ${s.name || s.firstMessage || "session"}`));
  banner.appendChild(vt);
  banner.appendChild(el("span", "viewer-note", "live Telegram session · follows along every 4s"));
  const close = el("button", null, "✕ close");
  close.onclick = viewerExit;
  banner.appendChild(close);
  main.insertBefore(banner, document.querySelector("#chat"));
  await refreshViewer();
  if (viewerMode) viewerMode.timer = setInterval(refreshViewer, 4000);
}

async function refreshViewer() {
  if (!viewerMode) return;
  const path = viewerMode.path;
  let v;
  try {
    v = await api(`/api/sessions/view?path=${encodeURIComponent(path)}`);
  } catch (e) {
    if (viewerMode && viewerMode.path === path && /404|missing/i.test(e.message)) {
      bannerNote("session file is gone (retention sweep?) — closing view");
      setTimeout(viewerExit, 1500);
    }
    return;
  }
  if (!viewerMode || viewerMode.path !== path) return; // exited while fetching
  const banner = document.querySelector("#viewer-banner");
  if (banner) {
    const title = banner.querySelector(".viewer-title");
    if (title && v.name) {
      title.textContent = "";
      title.appendChild(svgIcon("eye"));
      title.appendChild(document.createTextNode(` Read-only — ${v.name}`));
    }
    bannerNote(`follows along every 4s · updated ${fmtTime(new Date(v.modified).toISOString())}`);
  }
  messagesEl.innerHTML = "";
  const msgs = v.messages ?? [];
  if (!msgs.length) {
    messagesEl.appendChild(el("div", "no-matches", "Empty session"));
  } else {
    for (const m of msgs) {
      if (m.role === "user" || m.role === "assistant") addMessage(m.role, m.content, m);
    }
    groupToolWall();
    if (atBottom) forceBottom();
  }
  emptyHint.classList.add("hidden");
}

function bannerNote(text) {
  const note = document.querySelector("#viewer-banner .viewer-note");
  if (note) note.textContent = text;
}

// ---------- metrics view (cross-session token usage) ----------
// Pure disk read server-side (/api/metrics parses the session corpus); the
// modal shows totals, a per-day bar chart, a model breakdown and the top
// sessions. Session rows open in the read-only viewer — no second writer.

function fmtDuration(ms) {
  if (!ms) return "0s";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function metCard(value, key, title) {
  const c = el("div", "met-card");
  if (title) c.title = title;
  c.appendChild(el("div", "v", value));
  c.appendChild(el("div", "k", key));
  return c;
}

// Per-day token bars. Fixed viewBox; native <title> tooltips carry the breakdown.
function dayChart(days) {
  const W = 720, H = 130, pad = 6;
  const n = days.length;
  const bw = (W - pad * 2) / n;
  const max = Math.max(1, ...days.map((d) => d.total));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "met-chart");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Tokens per day");
  for (let i = 0; i < n; i++) {
    const d = days[i];
    const h = Math.max(1.5, Math.round((d.total / max) * (H - 16)));
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    r.setAttribute("x", (pad + i * bw + bw * 0.15).toFixed(1));
    r.setAttribute("y", H - h);
    r.setAttribute("width", Math.max(1, bw * 0.7).toFixed(1));
    r.setAttribute("height", h);
    r.setAttribute("rx", Math.min(2, bw * 0.2).toFixed(1));
    const t = document.createElementNS("http://www.w3.org/2000/svg", "title");
    t.textContent = `${d.date} · ${fmtTokens(d.total)} tok · ${d.turns} turn${d.turns === 1 ? "" : "s"} · ↑${fmtTokens(d.input)} ↓${fmtTokens(d.output)} · ${fmtTokens(d.cacheRead)} cached`;
    r.appendChild(t);
    svg.appendChild(r);
  }
  return svg;
}

function metTable(headers, rows) {
  const table = el("table", "met-table");
  const thead = table.createTHead();
  const hr = thead.insertRow();
  for (const [label, num] of headers) {
    const th = el("th", num ? "num" : null, label);
    hr.appendChild(th);
  }
  const tbody = table.createTBody();
  for (const { cells, onClick, title } of rows) {
    const tr = tbody.insertRow();
    if (onClick) { tr.className = "clickable"; tr.onclick = onClick; tr.tabIndex = 0; tr.onkeydown = (e) => { if (e.key === "Enter") onClick(); }; }
    if (title) tr.title = title;
    for (const [text, num] of cells) tr.appendChild(el("td", num ? "num" : null, text));
  }
  return table;
}

function renderMetrics(m, body) {
  body.innerHTML = "";
  const t = m.totals;
  // Summary cards
  const cards = el("div", "met-cards");
  cards.appendChild(metCard(fmtTokens(t.total), "tokens", "input + output + cached"));
  cards.appendChild(metCard(String(t.turns), "turns", "assistant replies (API calls)"));
  cards.appendChild(metCard(String(t.sessions), "sessions"));
  const promptTok = t.input + t.cacheRead + t.cacheWrite;
  const hit = promptTok > 0 ? Math.round((t.cacheRead / promptTok) * 100) : null;
  cards.appendChild(metCard(hit == null ? "—" : `${hit}%`, "cache hit", "prompt tokens served from cache"));
  cards.appendChild(metCard(fmtDuration(t.durationMs), "agent time", "sum of turn durations"));
  body.appendChild(cards);

  // Per-day chart
  body.appendChild(el("div", "met-section-title", `Tokens per day (${m.byDay.length} day${m.byDay.length === 1 ? "" : "s"})`));
  if (m.byDay.length) {
    body.appendChild(dayChart(m.byDay));
    const dates = el("div", "met-dates");
    dates.appendChild(el("span", null, m.byDay[0].date));
    dates.appendChild(el("span", null, m.byDay[m.byDay.length - 1].date));
    body.appendChild(dates);
  } else {
    body.appendChild(el("div", "met-note", "No usage recorded yet"));
  }

  // Model breakdown
  body.appendChild(el("div", "met-section-title", "By model"));
  if (m.byModel.length) {
    body.appendChild(metTable(
      [["Model", false], ["Turns", true], ["↑ input", true], ["↓ output", true], ["cached", true], ["total", true], ["sessions", true]],
      m.byModel.map((mm) => ({
        cells: [
          [`${mm.model}`, false], [String(mm.turns), true], [fmtTokens(mm.input), true],
          [fmtTokens(mm.output), true], [fmtTokens(mm.cacheRead), true],
          [fmtTokens(mm.total), true], [String(mm.sessions), true],
        ],
        title: mm.provider,
      })),
    ));
  } else {
    body.appendChild(el("div", "met-note", "No model usage recorded"));
  }

  // Top sessions (click → read-only viewer)
  body.appendChild(el("div", "met-section-title", `Sessions by tokens (top ${Math.min(25, m.sessions.length)})`));
  if (m.sessions.length) {
    body.appendChild(metTable(
      [["Session", false], ["Turns", true], ["↑ in", true], ["↓ out", true], ["cached", true], ["total", true], ["last used", false]],
      m.sessions.slice(0, 25).map((s) => {
        const label = (s.name || s.firstMessage || s.path.split("/").pop()).slice(0, 70);
        return {
          cells: [
            [s.telegram ? `tg · ${label}` : label, false], [String(s.turns), true],
            [fmtTokens(s.input), true], [fmtTokens(s.output), true],
            [fmtTokens(s.cacheRead), true], [fmtTokens(s.total), true],
            [s.lastAt ? fmtTime(s.lastAt) : "—", false],
          ],
          title: "Open read-only",
          onClick: () => { closeMetrics(); openViewer({ path: s.path, name: s.name, firstMessage: s.firstMessage }); },
        };
      }),
    ));
  } else {
    body.appendChild(el("div", "met-note", "No sessions with recorded usage"));
  }
  const note = el("div", "met-note", `Cost is zero for local providers (no pricing recorded) — tokens are the real metric. Generated ${fmtTime(m.generatedAt)} · click a session row to open it read-only.`);
  body.appendChild(note);
}

async function openMetrics() {
  const body = $("#metrics-body");
  body.innerHTML = "";
  body.appendChild(el("div", "met-note", "Parsing the session corpus…"));
  $("#metrics-overlay").classList.remove("hidden");
  let m;
  try {
    m = await api("/api/metrics");
  } catch (e) {
    body.innerHTML = "";
    body.appendChild(el("div", "met-note", `Failed to load metrics: ${e.message}`));
    return;
  }
  renderMetrics(m, body);
}

function closeMetrics() { $("#metrics-overlay").classList.add("hidden"); }

$("#metrics-btn").onclick = openMetrics;
$("#metrics-close").onclick = closeMetrics;
$("#metrics-overlay").onclick = (e) => { if (e.target === $("#metrics-overlay")) closeMetrics(); };

// ---------- settings (piweb.yaml via the settings page) ----------
// LAN/no-auth by design: the token field is write-only (masked after save, never
// echoed by the server). Telegram changes restart the bridge; everything else
// applies live or at the next session creation.
let settingsPayload = null; // last GET /api/settings

function settingsSection(title) {
  const s = el("div", "set-section");
  s.appendChild(el("div", "set-section-title", title));
  return s;
}
function settingsRow(label, control) {
  const r = el("label", "set-row");
  r.appendChild(el("span", "set-label", label));
  r.appendChild(control);
  return r;
}

async function openSettings() {
  const body = $("#settings-body");
  body.innerHTML = "";
  $("#settings-msg").textContent = "";
  try {
    const [s, modelsResp] = await Promise.all([api("/api/settings"), api("/api/models").catch(() => ({ models: [] }))]);
    settingsPayload = s;

    // --- Telegram ---
    const tg = settingsSection("Telegram bridge");
    const enabled = el("input"); enabled.type = "checkbox"; enabled.checked = s.telegram.enabled; enabled.id = "set-tg-enabled";
    tg.appendChild(settingsRow("Enabled (restarts the bridge on save)", enabled));
    const token = el("input"); token.type = "password"; token.id = "set-tg-token"; token.autocomplete = "off";
    token.placeholder = s.telegram.hasToken ? "•••••• stored — type to replace" : "not set";
    tg.appendChild(settingsRow("Bot token", token));
    const userId = el("input"); userId.type = "number"; userId.id = "set-tg-user";
    userId.value = s.telegram.allowedUserId || ""; userId.placeholder = "0 = auto-pair on first DM";
    tg.appendChild(settingsRow("Allowed user ID", userId));
    const retention = el("input"); retention.type = "number"; retention.min = "1"; retention.max = "100"; retention.id = "set-tg-retention";
    retention.value = s.telegram.sessionRetentionCount;
    tg.appendChild(settingsRow("Session retention (files kept)", retention));
    if (s.telegram.bridgeRunning) {
      const note = el("div", "set-note", "● bridge running");
      tg.appendChild(note);
    }
    body.appendChild(tg);

    // --- @hint aliases ---
    const hints = settingsSection("@hint aliases (composer @-mentions)");
    const rows = el("div", "set-alias-rows"); rows.id = "set-alias-rows";
    const addRow = (alias, server) => {
      const r = el("div", "set-alias-row");
      const a = el("input"); a.className = "set-alias"; a.value = alias; a.placeholder = "alias"; a.maxLength = 32;
      const sv = el("input"); sv.className = "set-alias-server"; sv.value = server; sv.placeholder = "mcp server name"; sv.maxLength = 64;
      const x = el("button", null, "✕"); x.title = "Remove";
      x.onclick = () => r.remove();
      r.append(a, sv, x);
      rows.appendChild(r);
    };
    for (const [alias, server] of Object.entries(s.hints.aliases)) addRow(alias, server);
    const addBtn = el("button", "set-add", "+ add alias");
    addBtn.onclick = () => addRow("", "");
    hints.appendChild(rows);
    hints.appendChild(addBtn);
    body.appendChild(hints);

    // --- defaults for new sessions ---
    const defs = settingsSection("Defaults for new sessions");
    const modelSel = el("select"); modelSel.id = "set-default-model";
    modelSel.appendChild(el("option", null, "(pi default)"));
    modelSel.firstChild.value = "";
    for (const m of modelsResp.models ?? []) {
      const o = el("option", null, m.name || m.id);
      o.value = `${m.provider}/${m.id}`;
      modelSel.appendChild(o);
    }
    const curModel = s.defaults.model;
    if (curModel) modelSel.value = curModel;
    defs.appendChild(settingsRow("Model", modelSel));
    const thinkSel = el("select"); thinkSel.id = "set-default-thinking";
    thinkSel.appendChild(el("option", null, "(leave default)"));
    thinkSel.firstChild.value = "";
    for (const lvl of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
      const o = el("option", null, lvl); o.value = lvl; thinkSel.appendChild(o);
    }
    if (s.defaults.thinkingLevel) thinkSel.value = s.defaults.thinkingLevel;
    defs.appendChild(settingsRow("Thinking level", thinkSel));
    body.appendChild(defs);

    // --- uploads ---
    const up = settingsSection("Uploads");
    const cap = el("input"); cap.type = "number"; cap.min = "0.1"; cap.max = "50"; cap.step = "0.5"; cap.id = "set-image-cap";
    cap.value = s.uploads.imageCapMB;
    up.appendChild(settingsRow("Inline image cap (MB, transcript payloads)", cap));
    body.appendChild(up);

    // --- MCP servers for web sessions ---
    const mcp = settingsSection("MCP servers for web sessions");
    const note = el("div", "set-note", "Applies to sessions created after saving. The Telegram bridge never loads MCP.");
    mcp.appendChild(note);
    const wrap = el("div", "set-mcp-list");
    const all = s.mcp.available ?? [];
    const selected = s.mcp.servers.length ? new Set(s.mcp.servers) : new Set(all); // empty config = all
    for (const name of all) {
      const l = el("label", "set-mcp-item");
      const cb = el("input"); cb.type = "checkbox"; cb.checked = selected.has(name); cb.dataset.server = name;
      l.appendChild(cb);
      l.appendChild(document.createTextNode(" " + name));
      wrap.appendChild(l);
    }
    if (!all.length) wrap.appendChild(el("div", "set-note", "No servers in mcp.json"));
    mcp.appendChild(wrap);
    body.appendChild(mcp);

    // --- service actions ---
    const svc = settingsSection("Service");
    svc.appendChild(el("div", "set-note", "Reload = /reload: refresh extensions, skills, prompt templates and settings for this session (idle sessions only). Restart = restart the pi-web service (the page reloads itself when it's back)."));
    const btnRow = el("div", "set-btn-row");
    const reloadBtn = el("button", "set-action", "Reload");
    const restartBtn = el("button", "set-action danger", "Restart");
    btnRow.append(reloadBtn, restartBtn);
    svc.appendChild(btnRow);
    body.appendChild(svc);

    const svcMsg = (t) => { $("#settings-msg").textContent = t; };
    reloadBtn.onclick = async () => {
      reloadBtn.disabled = restartBtn.disabled = true;
      try {
        await api("/api/reload", { method: "POST" });
        svcMsg("Reloaded — extensions and settings refreshed");
      } catch (e) {
        svcMsg(`Reload failed: ${e.message}`);
      }
      reloadBtn.disabled = restartBtn.disabled = false;
    };
    restartBtn.onclick = async () => {
      reloadBtn.disabled = restartBtn.disabled = true;
      try {
        await api("/api/restart", { method: "POST" });
      } catch (e) {
        svcMsg(`Restart failed: ${e.message}`);
        reloadBtn.disabled = restartBtn.disabled = false;
        return;
      }
      svcMsg("Restarting service…");
      const started = Date.now();
      const timer = setInterval(async () => {
        if (Date.now() - started > 45000) {
          clearInterval(timer);
          svcMsg("Still not back after 45s — check journalctl --user -u pi-web");
          reloadBtn.disabled = restartBtn.disabled = false;
          return;
        }
        try {
          await api("/api/state");
          clearInterval(timer);
          location.reload(); // server is back — fresh page, same session
        } catch { /* still down, keep polling */ }
      }, 1500);
    };

    $("#settings-overlay").classList.remove("hidden");
  } catch (e) {
    $("#settings-msg").textContent = `Failed to load settings: ${e.message}`;
    $("#settings-overlay").classList.remove("hidden");
  }
}

function closeSettings() {
  $("#settings-overlay").classList.add("hidden");
}

$("#settings-btn").onclick = openSettings;
$("#settings-close").onclick = closeSettings;
$("#settings-overlay").onclick = (e) => { if (e.target === $("#settings-overlay")) closeSettings(); };

$("#settings-save").onclick = async () => {
  const msg = $("#settings-msg");
  const btn = $("#settings-save");
  btn.disabled = true;
  try {
    const tokenEl = $("#set-tg-token");
    const body = {
      telegram: {
        enabled: $("#set-tg-enabled").checked,
        allowedUserId: Number($("#set-tg-user").value) || 0,
        sessionRetentionCount: Number($("#set-tg-retention").value) || 10,
      },
    };
      // Token is write-only: send only when the user typed a new one
      if (tokenEl.value.trim()) body.telegram.botToken = tokenEl.value.trim();
      const aliases = {};
      for (const r of $("#set-alias-rows").children) {
        const a = r.querySelector(".set-alias").value.trim().toLowerCase();
        const sv = r.querySelector(".set-alias-server").value.trim().toLowerCase();
        if (a && sv) aliases[a] = sv;
      }
      if (Object.keys(aliases).length) body.hints = { aliases };
      body.defaults = { model: $("#set-default-model").value, thinkingLevel: $("#set-default-thinking").value };
      body.uploads = { imageCapMB: Number($("#set-image-cap").value) || 2 };
      body.mcp = { servers: [...$("#settings-body").querySelectorAll(".set-mcp-item input:checked")].map((cb) => cb.dataset.server) };
      const resp = await api("/api/settings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      msg.textContent = resp.telegram.enabled && resp.telegram.bridgeRunning
        ? "Saved — Telegram bridge running"
        : resp.telegram.enabled
          ? "Saved — Telegram enabled but the bridge didn't start (check the bot token in journald)"
          : "Saved";
      // Refresh state so the sidebar tabs/bridge marker reflect any change
      api("/api/state").then(applyState).catch(() => {});
      setTimeout(closeSettings, 1200);
    } catch (e) {
      msg.textContent = `Save failed: ${e.message}`;
    }
    btn.disabled = false;
  };

// ---------- boot ----------
connectSSE();
api("/api/state").then(applyState).catch((e) => {
  messagesEl.appendChild(el("div", "msg error"));
  messagesEl.lastChild.appendChild(el("div", "bubble", `Failed to load state: ${e.message}`));
});