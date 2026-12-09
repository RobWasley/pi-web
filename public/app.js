// Pi Web frontend — vanilla JS, no build step.
const $ = (sel) => document.querySelector(sel);
const messagesEl = $("#messages");
const emptyHint = $("#empty-hint");
const input = $("#input");
const sendBtn = $("#send-btn");
const sessionListEl = $("#session-list");

let state = null;              // last /api/state payload
let live = null;               // { msgEl, textEl, thinkingEl, toolArgs: {} } current streaming assistant message
let rafPending = false;
let pendingAttachments = [];   // [{name, path, mimeType, size, dataBase64}]

marked.setOptions({ breaks: true, gfm: true });

// ---------- helpers ----------
async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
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
    d.appendChild(el("summary", null, block.redacted ? "💭 Thinking (redacted)" : "💭 Thinking"));
    d.appendChild(el("div", "body", block.thinking || ""));
    container.appendChild(d);
  } else if (block.type === "toolCall") {
    const result = toolResultFor(block.id);
    const d = el("details", "block tool" + (result?.isError ? " is-error" : ""));
    const args = typeof block.arguments === "string" ? block.arguments : JSON.stringify(block.arguments ?? {}, null, 2);
    d.appendChild(el("summary", null, `🔧 ${block.name}`));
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
  } else {
    for (const b of blocks || []) renderBlock(wrap, b);
    const line = metaLine(meta || {});
    if (line) wrap.appendChild(el("div", "msg-meta", line));
  }
  messagesEl.appendChild(wrap);
  emptyHint.classList.add("hidden");
  return wrap;
}

function renderTranscript() {
  messagesEl.innerHTML = "";
  const msgs = state?.messages ?? [];
  if (!msgs.length) { emptyHint.classList.remove("hidden"); return; }
  emptyHint.classList.add("hidden");
  for (const m of msgs) {
    if (m.role === "user" || m.role === "assistant") addMessage(m.role, m.content, m);
    // toolResult messages render inside their toolCall block
  }
}

// ---------- sidebar ----------
function renderSidebar() {
  sessionListEl.innerHTML = "";
  for (const s of state?.sessions ?? []) {
    const item = el("div", "session-item" + (s.id === state.sessionId ? " active" : ""));
    item.appendChild(el("span", "title", s.name || s.firstMessage || "(untitled)"));
    const actions = el("span", "actions");
    const ren = el("button", null, "✎");
    ren.title = "Rename";
    ren.onclick = async (ev) => {
      ev.stopPropagation();
      const name = prompt("Session name:", s.name || s.firstMessage || "");
      if (name?.trim()) await api("/api/sessions/rename", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
    };
    const del = el("button", null, "🗑");
    del.title = "Delete";
    del.onclick = async (ev) => {
      ev.stopPropagation();
      if (!confirm("Delete this session?")) return;
      await api(`/api/sessions/${s.id}`, { method: "DELETE" });
    };
    actions.append(ren, del);
    item.appendChild(actions);
    item.onclick = () => {
      api("/api/sessions/open", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: s.path }),
      });
      if (innerWidth <= 700) setSidebar(true); // mobile: tuck sidebar away after picking
    };
    sessionListEl.appendChild(item);
  }
}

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
}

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

function applyState(next) {
  state = next;
  renderSidebar();
  renderTranscript();
  $("#model-chip").textContent = state.model ? `${state.model.name || state.model.id}` : "—";
  $("#session-title").textContent = state.sessionName || "Pi Web";
  $("#ws-path").textContent = state.workspace;
  setBusy(state.busy);
  forceBottom(); // land at the newest message, not the top
  fetchStats();
}

function setBusy(b) {
  $("#busy-dot").classList.toggle("hidden", !b);
  sendBtn.classList.toggle("stop", !!b);
  sendBtn.textContent = b ? "■" : "➤";
  sendBtn.title = b ? "Stop" : "Send";
}

// ---------- live streaming ----------
let runStart = null;      // performance.now() at agent_start, for TTFT
let lastTTFT = null;      // measured time-to-first-token of the current run

function startLiveAssistant() {
  live = {
    msgEl: el("div", "msg assistant"),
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
  if (!ev || !ev.type) return;
  switch (ev.type) {
    case "agent_start":
      setBusy(true);
      runStart = performance.now();
      lastTTFT = null;
      break;
    case "agent_settled":
      setBusy(false);
      live = null;
      runStart = null;
      fetchStats(); // context usage + compaction count change after a run
      break;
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
          live.thinkingEl.appendChild(el("summary", null, "💭 Thinking"));
          live.thinkingEl.appendChild(el("div", "body"));
          live.msgEl.prepend(live.thinkingEl);
        }
        live.thinkingEl.querySelector(".body").textContent += ae.delta;
        scrollDown();
      }
      break;
    }
    case "message_end":
      // Authoritative render replaces any live approximation
      if (ev.message?.role === "assistant" && live) {
        const meta = { usage: ev.message.usage, durationMs: ev.message.durationMs ?? null };
        if (lastTTFT != null) { meta.ttft = lastTTFT; lastTTFT = null; } // TTFT belongs to the run's first reply
        const wrap = el("div", "msg assistant");
        for (const b of ev.message.content || []) renderBlock(wrap, b);
        const line = metaLine(meta);
        if (line) wrap.appendChild(el("div", "msg-meta", line));
        live.msgEl.replaceWith(wrap);
        live = null;
      }
      break;
    case "tool_execution_start": {
      if (!live) startLiveAssistant();
      const d = el("details", "block tool");
      d.appendChild(el("summary", null, `🔧 ${ev.toolName} `));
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
      }
      scrollDown();
      break;
    }
    case "error":
      addMessage("error", [{ type: "text", text: ev.message || "error" }]);
      break;
  }
}

// ---------- SSE ----------
function connectSSE() {
  const es = new EventSource("/api/events");
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "event") handleEvent(msg.event);
    else if (msg.type === "switched") { live = null; applyState(msg.state); }
    else if (msg.type === "error") handleEvent({ type: "error", message: msg.message });
  };
  es.onerror = () => { /* EventSource auto-reconnects (retry: 2000) */ };
}

// ---------- composer ----------
function autoresize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 200) + "px";
}
input.addEventListener("input", autoresize);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});

async function send() {
  const text = input.value.trim();
  if (!text && !pendingAttachments.length) return;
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
  addMessage("user", userBlocks);
  scrollDown(true);
  pendingAttachments = [];
  renderAttachments();
  try {
    await api("/api/prompt", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: full,
        images: images.map((a) => ({ mimeType: a.mimeType, dataBase64: a.dataBase64 })),
      }),
    });
  } catch (e) {
    addMessage("error", [{ type: "text", text: e.message }]);
  }
}

sendBtn.onclick = () => {
  if (sendBtn.classList.contains("stop")) api("/api/stop", { method: "POST" });
  else send();
};

$("#new-chat").onclick = () => api("/api/sessions/new", { method: "POST" });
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
    const chip = el("span", "chip", `📄 ${a.name} (${Math.round(a.size / 1024)}KB)`);
    const x = el("button", null, "×");
    x.onclick = () => { pendingAttachments.splice(i, 1); renderAttachments(); };
    chip.appendChild(x);
    wrap.appendChild(chip);
  });
}

$("#attach-btn").onclick = () => $("#file-input").click();
$("#file-input").onchange = async (e) => {
  for (const file of e.target.files) {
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
  e.target.value = "";
  renderAttachments();
};

// ---------- boot ----------
connectSSE();
api("/api/state").then(applyState).catch((e) => {
  messagesEl.appendChild(el("div", "msg error"));
  messagesEl.lastChild.appendChild(el("div", "bubble", `Failed to load state: ${e.message}`));
});