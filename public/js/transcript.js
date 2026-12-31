// Transcript rendering: messages, thinking/tool blocks, edit & resend, fork,
// compaction indicator, tool-call wall grouping, notices, error+retry.
import { $, el, svgIcon, withIcon, escapeHtml, messagesEl, emptyHint, copyText, fmtTime, fmtTokens } from "./dom.js";
import { app, viewSettings } from "./store.js";
import { api } from "./api.js";
import { renderMarkdown, linkifyImagePaths } from "./markdown.js";
import { scrollDown } from "./scroll.js";
import { doPrompt, autoresize } from "./composer.js";
import { gameEdit, gameFork, gameMessageSent } from "./game.js";
import { petFork, petRetry } from "./pet.js";

// Per-block expand/collapse. The .body is capped at 150px with its own scroll;
// this lifts the cap so a long thinking/tool output can be read in full. The
// button is a child of <details> (NOT the <summary>) and absolutely positioned
// over the heading, so clicking it never triggers the summary's open/close
// toggle — no preventDefault dance needed.
export function addBlockExpand(d) {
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

// With tail on, pin every open block's scroll container to its newest output
export function applyTailScroll(root = messagesEl) {
  if (!viewSettings.tail) return;
  root.querySelectorAll("details.block").forEach((d) => {
    if (!d.open) return;
    const b = d.querySelector(".body");
    if (b) b.scrollTop = b.scrollHeight;
  });
}

function toolResultFor(id) {
  // find a toolResult message matching a toolCall id (for history render)
  if (!app.state) return null;
  for (const m of app.state.messages) {
    if (m.role === "toolResult" && m.toolCallId === id) return m;
  }
  return null;
}

// Live thinking has no per-block usage (the SDK only reports it at
// message_end), so we estimate: ~4 chars per token. Deliberately rough —
// the point is a sense of "how much is it thinking", not billing accuracy.
export function estThinkingTokens(text) {
  return Math.ceil((text?.length ?? 0) / 4);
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
    const tok = el("span", "think-tok", `~${fmtTokens(estThinkingTokens(block.thinking))} tok`);
    tok.title = "Estimated tokens in this thinking block (~4 chars/token)";
    ts.appendChild(tok);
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
    body.dataset.call = block.id;
    body.appendChild(el("div", "details-args", args.length > 1500 ? args.slice(0, 1500) + "…" : args));
    if (result) {
      const text = (result.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      const div = el("div"); // escaped, then image-path linkified (tool output can mention file paths)
      div.innerHTML = linkifyImagePaths(escapeHtml(result.isError ? "ERROR:\n" + text : text));
      body.appendChild(div);
    } else {
      // joined mid-run: it's still going, and events.js fills this in
      body.appendChild(app.state?.busy && !app.viewerMode ? el("div", "result running", "running") : el("div", null, "(no result recorded)"));
    }
    d.appendChild(body);
    container.appendChild(d);
  }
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

export function addMessage(role, blocks, meta) {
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
  if (app.viewerMode) return; // read-only view: no edit/copy/fork actions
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
      $("#input").value = text;
      autoresize();
      $("#input").focus();
      gameFork();
      petFork(); // the companion carries a box out the door (T40)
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
      app.lastPrompt = { text, images: [] }; // retry after an edit-resend failure resends the edit
      await api("/api/edit-resend", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId, text }),
      });
      gameMessageSent(text);
      gameEdit();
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

export function renderTranscript() {
  messagesEl.innerHTML = "";
  const msgs = app.state?.messages ?? [];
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
// app.compactionNote so it survives the full re-render the new projection
// triggers; cleared when you switch to a different session.
export function renderCompactionNote() {
  messagesEl.querySelectorAll(".compact-note").forEach((n) => n.remove());
  if (!app.compactionNote) return;
  const note = el("div", "compact-note" + (app.compactionNote.status === "compacting" ? " compacting" : ""));
  note.appendChild(el("span", "compact-line"));
  const label = el("span", "compact-label");
  if (app.compactionNote.status === "compacting") {
    label.textContent = "Compacting context…";
  } else {
    label.classList.add("done");
    const { before, after } = app.compactionNote;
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
  if (app.compactionNote.status === "compacted" && messagesEl.firstChild)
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
export function groupToolWall() {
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
    ts.appendChild(svgIcon("wrench"));
    ts.appendChild(document.createTextNode(` ${n} tool calls`));
    kids = [...messagesEl.children]; // indices shifted; resume after the group
    i = kids.indexOf(group) + 1;
  }
}

// Transient in-chat notice (slash-command feedback, /help). Cleared on the
// next transcript re-render, like everything else in #messages.
export function showNotice(text) {
  messagesEl.querySelectorAll(".notice").forEach((n) => n.remove());
  const n = el("div", "notice", text);
  messagesEl.appendChild(n);
  scrollDown();
}

// Error bubbles get a retry button when there's a prompt to resend
export function addErrorWithRetry(msg) {
  const wrap = addMessage("error", [{ type: "text", text: msg }]);
  if (app.lastPrompt) {
    const retry = el("button", "retry-btn", "↻ retry");
    retry.title = "Resend the last prompt";
    retry.onclick = () => { wrap.remove(); petRetry(); doPrompt(app.lastPrompt.text, app.lastPrompt.images); };
    wrap.appendChild(retry);
  }
  return wrap;
}

// After a run, optimistic user bubbles (added client-side at send time) lack
// the server-assigned entryId that edit-and-resend needs. Pull /api/state and
// add the edit button to any user meta line missing one. No-op if counts drift.
export async function syncUserEntryIds() {
  try {
    const st = await api("/api/state");
    // The run added messages this page only drew. Keep our copy current: export,
    // cancelling an edit and tool results all read from it.
    if (app.state && st.sessionId === app.state.sessionId && !st.busy) app.state.messages = st.messages;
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
